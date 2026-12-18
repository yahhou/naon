import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Sentence, Vocabulary, ReadingSettings } from '../types';
import { matchSentenceTokens, TokenSpan } from '../services/textMatcher';
import { legibleTextColor, SELECTION_BG_COLOR } from '../utils/color';
import { VocabularyPopup } from './VocabularyPopup';
import { VocabularyGrade } from '../services/training';

export interface SelectedTokenRef {
  id: string;
  text: string;
  cleanWord: string;
  startIndex: number;
  endIndex: number;
}

interface InteractiveSentenceProps {
  sentence: Sentence;
  vocabularyList: Vocabulary[];
  settings: ReadingSettings;
  isActive?: boolean;
  stagedTokens: SelectedTokenRef[];
  onRightClickToken: (token: TokenSpan, e: React.MouseEvent) => void;
  onSelectWord: (word: string) => void;
  onConfirmStagedRegistration?: () => void;
  onEditVocab: (vocab: Vocabulary) => void;
  onDeleteVocab: (vocabId: string) => void;
  onStatusChange?: (vocab: Vocabulary, status: Vocabulary['status']) => void;
  onRecordEncounter?: (vocab: Vocabulary) => void;
  onTextSelection: (text: string, rect: DOMRect) => void;
  /** Test grades (A-E) per vocabulary id, used for the popup colors. */
  grades?: Map<string, VocabularyGrade>;
}

interface BridgeLine {
  id: string;
  groupId: string;
  d: string;
  x1: number;
  x2: number;
  y: number;
  isStaged?: boolean;
}

export const InteractiveSentence: React.FC<InteractiveSentenceProps> = ({
  sentence,
  vocabularyList,
  settings,
  stagedTokens = [],
  onRightClickToken,
  onSelectWord,
  onConfirmStagedRegistration,
  onEditVocab,
  onDeleteVocab,
  onRecordEncounter,
  onTextSelection,
  grades,
}) => {
  const [activePopupVocab, setActivePopupVocab] = useState<Vocabulary | null>(null);
  const [activePopupMatchedForm, setActivePopupMatchedForm] = useState<string | undefined>(undefined);
  const [activePopupIsInflected, setActivePopupIsInflected] = useState<boolean>(false);
  const [popupPos, setPopupPos] = useState<{ x: number; y: number } | null>(null);
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  const [bridges, setBridges] = useState<BridgeLine[]>([]);

  const containerRef = useRef<HTMLDivElement>(null);
  const lastContextMenuTimeRef = useRef<number>(0);
  const popupCloseTimeoutRef = useRef<number | null>(null);
  // Encounters already counted this session for (vocabularyId: sentence id)
  // so hovers/clicks on the same word in the same sentence count only once.
  const countedEncountersRef = useRef<Set<string>>(new Set());

  // Compute tokens from sentence text and vocabulary
  const tokens = React.useMemo(() => {
    return matchSentenceTokens(sentence.text, vocabularyList);
  }, [sentence.text, vocabularyList]);

  // Record an encounter for a surfaced saved word: bump the occurrence count
  // once per (word, sentence) per session and keep the open popup in sync.
  const recordEncounter = useCallback((vocab: Vocabulary) => {
    if (!onRecordEncounter) return;
    const key = `${vocab.id}:${sentence.id}`;
    if (countedEncountersRef.current.has(key)) return;
    countedEncountersRef.current.add(key);
    const updated: Vocabulary = {
      ...vocab,
      appearanceCount: (vocab.appearanceCount || 1) + 1,
    };
    setActivePopupVocab(updated);
    onRecordEncounter(updated);
  }, [onRecordEncounter, sentence.id]);

  // Check if a token is in the staged list
  const isTokenStaged = useCallback(
    (token: TokenSpan): boolean => {
      return stagedTokens.some(
        (st) =>
          (st.startIndex === token.startIndex && st.endIndex === token.endIndex) ||
          st.id === token.id
      );
    },
    [stagedTokens]
  );

  const getStagedIndex = useCallback(
    (token: TokenSpan): number => {
      return stagedTokens.findIndex(
        (st) =>
          (st.startIndex === token.startIndex && st.endIndex === token.endIndex) ||
          st.id === token.id
      );
    },
    [stagedTokens]
  );

  // Recalculate SVG bridge lines between discontinuous group members & staged words
  const updateBridges = useCallback(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    const containerRect = container.getBoundingClientRect();

    const newBridges: BridgeLine[] = [];

    // 1. Registered discontinuous groups
    const groupElements = container.querySelectorAll<HTMLElement>('[data-is-disc="true"]');
    const groupMap = new Map<string, HTMLElement[]>();

    groupElements.forEach((el) => {
      const gId = el.getAttribute('data-group-id');
      if (gId) {
        if (!groupMap.has(gId)) groupMap.set(gId, []);
        groupMap.get(gId)!.push(el);
      }
    });

    groupMap.forEach((elements, gId) => {
      if (elements.length < 2) return;
      const sorted = Array.from(elements).sort((a, b) => {
        return a.getBoundingClientRect().left - b.getBoundingClientRect().left;
      });

      for (let i = 0; i < sorted.length - 1; i++) {
        const elA = sorted[i];
        const elB = sorted[i + 1];
        const rectA = elA.getBoundingClientRect();
        const rectB = elB.getBoundingClientRect();

        const x1 = rectA.left + rectA.width / 2 - containerRect.left;
        const y1 = rectA.bottom - containerRect.top + 2;
        const x2 = rectB.left + rectB.width / 2 - containerRect.left;
        const y2 = rectB.bottom - containerRect.top + 2;

        const baseY = Math.max(y1, y2);
        const arcDepth = Math.min(10, Math.max(4, (x2 - x1) * 0.06));
        const path = `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${baseY + arcDepth} ${x2} ${y2}`;

        newBridges.push({
          id: `bridge_${gId}_${i}`,
          groupId: gId,
          d: path,
          x1,
          x2,
          y: baseY,
        });
      }
    });

    // 2. Real-time Staged Words Bridge
    const stagedEls = container.querySelectorAll<HTMLElement>('[data-is-staged="true"]');
    if (stagedEls.length >= 2) {
      const sortedStaged = Array.from(stagedEls).sort((a, b) => {
        return a.getBoundingClientRect().left - b.getBoundingClientRect().left;
      });

      for (let i = 0; i < sortedStaged.length - 1; i++) {
        const elA = sortedStaged[i];
        const elB = sortedStaged[i + 1];
        const rectA = elA.getBoundingClientRect();
        const rectB = elB.getBoundingClientRect();

        const x1 = rectA.left + rectA.width / 2 - containerRect.left;
        const y1 = rectA.bottom - containerRect.top + 2;
        const x2 = rectB.left + rectB.width / 2 - containerRect.left;
        const y2 = rectB.bottom - containerRect.top + 2;

        const baseY = Math.max(y1, y2);
        const arcDepth = Math.min(10, Math.max(4, (x2 - x1) * 0.06));
        const path = `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${baseY + arcDepth} ${x2} ${y2}`;

        newBridges.push({
          id: `bridge_staged_${i}`,
          groupId: 'staged_group',
          d: path,
          x1,
          x2,
          y: baseY,
          isStaged: true,
        });
      }
    }

    setBridges(newBridges);
  }, []);

  useLayoutEffect(() => {
    updateBridges();
    window.addEventListener('resize', updateBridges);
    return () => window.removeEventListener('resize', updateBridges);
  }, [tokens, stagedTokens, updateBridges]);

  // Handle text selection on mouseup
  const handleMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;

    const text = selection.toString().trim();
    if (text.length > 1 && text.includes(' ')) {
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      onTextSelection(text, rect);
    }
  };

  // Anchor point for the popup: the horizontal center of the token's text and
  // the text baseline. Box and range rects both include space below the glyphs
  // (line-height half-leading, or the font's descender), which looked like a
  // gap. A zero-size inline-block probe sits exactly on the baseline, and that
  // measurement is the same in Chrome, Safari and Android WebView.
  const getTokenAnchor = (el: HTMLElement): { x: number; y: number } => {
    const range = document.createRange();
    range.selectNodeContents(el);
    let rect = range.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) rect = el.getBoundingClientRect();

    const probe = document.createElement('span');
    probe.style.cssText =
      'display:inline-block;width:0;height:0;vertical-align:baseline;pointer-events:none;';
    el.appendChild(probe);
    const probeRect = probe.getBoundingClientRect();
    probe.remove();

    const baseline = probeRect.height === 0 && probeRect.top > 0
      ? probeRect.bottom
      : rect.bottom;
    return {
      x: rect.left + rect.width / 2,
      y: baseline,
    };
  };

  const handleTokenHover = (token: TokenSpan, e: React.MouseEvent) => {
    if (popupCloseTimeoutRef.current) {
      window.clearTimeout(popupCloseTimeoutRef.current);
      popupCloseTimeoutRef.current = null;
    }

    if (token.groupId) {
      setHoveredGroupId(token.groupId);
    }

    if (settings.popupTrigger !== 'hover') return;

    if (!token.isRegistered || !token.vocabulary) return;

    setPopupPos(getTokenAnchor(e.currentTarget as HTMLElement));
    setActivePopupVocab(token.vocabulary);
    setActivePopupMatchedForm(token.matchedForm);
    setActivePopupIsInflected(Boolean(token.isInflectedMatch));
    recordEncounter(token.vocabulary);
  };

  const handleTokenMouseLeave = () => {
    setHoveredGroupId(null);
    if (settings.popupTrigger !== 'hover') return;
    // Leave just enough time to move across the small gap into the popup.
    popupCloseTimeoutRef.current = window.setTimeout(() => {
      setActivePopupVocab(null);
      setActivePopupMatchedForm(undefined);
      setActivePopupIsInflected(false);
      popupCloseTimeoutRef.current = null;
    }, 120);
  };

  const cancelPopupClose = () => {
    if (popupCloseTimeoutRef.current) {
      window.clearTimeout(popupCloseTimeoutRef.current);
      popupCloseTimeoutRef.current = null;
    }
  };

  const closeHoverPopup = () => {
    if (settings.popupTrigger !== 'hover') return;
    setActivePopupVocab(null);
    setActivePopupMatchedForm(undefined);
    setActivePopupIsInflected(false);
    setHoveredGroupId(null);
  };

  useEffect(() => () => {
    if (popupCloseTimeoutRef.current) window.clearTimeout(popupCloseTimeoutRef.current);
  }, []);

  // LEFT-click handler
  const handleTokenClick = (token: TokenSpan, e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();

    if (Date.now() - lastContextMenuTimeRef.current < 400) {
      return;
    }

    if (e.shiftKey) {
      onRightClickToken(token, e);
      return;
    }

    if (isTokenStaged(token)) {
      if (stagedTokens.length > 0 && onConfirmStagedRegistration) {
        onConfirmStagedRegistration();
      }
      return;
    }

    if (token.isRegistered && token.vocabulary) {
      if (activePopupVocab?.id === token.vocabulary.id) {
        setActivePopupVocab(null);
      } else {
        setPopupPos(getTokenAnchor(e.currentTarget as HTMLElement));
        setActivePopupVocab(token.vocabulary);
        setActivePopupMatchedForm(token.matchedForm);
        setActivePopupIsInflected(Boolean(token.isInflectedMatch));
        recordEncounter(token.vocabulary);
      }
      return;
    }

    if (token.isWord && token.cleanWord) {
      onSelectWord(token.cleanWord);
    }
  };

  // RIGHT-click handler (contextmenu)
  const handleTokenContextMenu = (token: TokenSpan, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    lastContextMenuTimeRef.current = Date.now();

    if (token.isWord && token.cleanWord) {
      onRightClickToken(token, e);
    }
  };

  // Close popup when clicking outside
  useEffect(() => {
    const handleDocClick = () => {
      setActivePopupVocab(null);
    };
    window.addEventListener('click', handleDocClick);
    return () => window.removeEventListener('click', handleDocClick);
  }, []);

  // Colors are FIXED by design (not user-configurable): saved words are yellow,
  // adjusted per theme so they stay readable.
  const registeredTextColor = legibleTextColor('#fde047', settings.theme);
  // Staged (pending save) tokens get a temporary selection background plus a gold
  // ring, matching the staged bridge lines.
  const SELECTION_BG = SELECTION_BG_COLOR;
  const stagedRing = settings.theme === 'dark' ? '#fde047' : '#ca8a04';

  return (
    <div
      ref={containerRef}
      onMouseUp={handleMouseUp}
      onContextMenu={(e) => {
        e.preventDefault();
      }}
      className="relative inline-block select-text pb-2.5"
    >
      {/* SVG Bridge Lines: clean and simple dashed curves */}
      {bridges.length > 0 && (
        <svg
          className="absolute inset-0 w-full h-full pointer-events-none overflow-visible z-10"
          aria-hidden="true"
        >
          {bridges.map((b) => {
            const isHovered = hoveredGroupId === b.groupId || b.isStaged;
            const strokeColor = b.isStaged
              ? '#ca8a04'
              : settings.theme === 'dark'
              ? '#fde047'
              : '#ca8a04';

            return (
              <g key={b.id}>
                <path
                  d={b.d}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={isHovered ? 1.5 : 1}
                  strokeDasharray={b.isStaged ? 'none' : '3 2'}
                  strokeOpacity={isHovered ? 0.75 : 0.45}
                  strokeLinecap="round"
                />
                <circle cx={b.x1} cy={b.y} r={1.6} fill={strokeColor} fillOpacity={0.6} />
                <circle cx={b.x2} cy={b.y} r={1.6} fill={strokeColor} fillOpacity={0.6} />
              </g>
            );
          })}
        </svg>
      )}

      {/* Tokens Rendering:
          Saved words have no background — their TEXT color (from settings, default
          yellow) marks them. Staged pending words show a temporary selection
          background plus a gold ring and an order badge.
      */}
      {tokens.map((token) => {
        const isStaged = isTokenStaged(token);
        const stagedIndex = getStagedIndex(token);

        // Registered vocabulary: colored text only, no background highlight
        if (token.isRegistered && token.vocabulary) {
          const isStagedNow = isStaged;

          return (
            <span
              key={token.id}
              data-group-id={token.groupId}
              data-is-disc={token.isDiscontinuous ? 'true' : 'false'}
              data-is-staged={isStagedNow ? 'true' : 'false'}
              onClick={(e) => handleTokenClick(token, e)}
              onContextMenu={(e) => handleTokenContextMenu(token, e)}
              onMouseEnter={(e) => handleTokenHover(token, e)}
              onMouseLeave={handleTokenMouseLeave}
              style={{
                backgroundColor: isStagedNow ? SELECTION_BG : undefined,
                color: isStagedNow ? '#1c1917' : registeredTextColor,
                boxShadow: isStagedNow ? `0 0 0 1.5px ${stagedRing}` : undefined,
              }}
              className={`relative cursor-pointer px-0.5 mx-0.5 rounded-xs transition-colors inline-block select-text ${
                isStagedNow
                  ? 'font-medium'
                  : 'font-semibold hover:opacity-85'
              }`}
              title={
                isStagedNow
                  ? `Selected (${stagedIndex + 1}) - Right-click again to save`
                  : token.isInflectedMatch
                  ? `Expression: ${token.vocabulary.term} (Inflected form)`
                  : 'Registered expression - Click to view'
              }
            >
              {token.text}

              {/* Minimal staged order indicator */}
              {isStagedNow && (
                <span className="absolute -top-2.5 -right-1 bg-stone-800 text-white text-[9px] w-3.5 h-3.5 rounded-full flex items-center justify-center font-mono font-medium">
                  {stagedIndex + 1}
                </span>
              )}
            </span>
          );
        }

        // Plain word
        if (token.isWord) {
          return (
            <span
              key={token.id}
              data-is-staged={isStaged ? 'true' : 'false'}
              onClick={(e) => handleTokenClick(token, e)}
              onContextMenu={(e) => handleTokenContextMenu(token, e)}
              style={
                isStaged
                  ? {
                      backgroundColor: SELECTION_BG,
                      color: '#1c1917',
                      boxShadow: `0 0 0 1.5px ${stagedRing}`,
                    }
                  : undefined
              }
              className={`relative cursor-pointer transition-colors rounded-xs px-0.5 mx-0.5 select-text ${
                isStaged
                  ? 'font-medium'
                  : 'hover:opacity-75'
              }`}
              title={
                isStaged
                  ? `Selected (${stagedIndex + 1}) - Right-click again to save`
                  : 'Right-click to select / Right-click again to save'
              }
            >
              {token.text}

              {/* Minimal staged order indicator */}
              {isStaged && (
                <span className="absolute -top-2.5 -right-1 bg-stone-800 text-white text-[9px] w-3.5 h-3.5 rounded-full flex items-center justify-center font-mono font-medium">
                  {stagedIndex + 1}
                </span>
              )}
            </span>
          );
        }

        // Whitespace or punctuation
        return <span key={token.id}>{token.text}</span>;
      })}

      {/* Vocabulary Popup on hover or click.
          Rendered in a portal on document.body: the reader sits inside
          .tab-drag-layer (will-change: transform), which would otherwise make
          this fixed element position itself against that layer and drop a
          whole line below the word. */}
      {activePopupVocab && popupPos && createPortal(
        <div
          data-popup="true"
          style={{
            position: 'fixed',
            left: `${Math.min(Math.max(popupPos.x, 160), window.innerWidth - 160)}px`,
            top: `${popupPos.y}px`,
            transform: 'translateX(-50%)',
            zIndex: 60,
          }}
          onMouseEnter={cancelPopupClose}
          onMouseLeave={closeHoverPopup}
        >
          <VocabularyPopup
            vocabulary={activePopupVocab}
            matchedForm={activePopupMatchedForm}
            isInflected={activePopupIsInflected}
            settings={settings}
            grade={grades?.get(activePopupVocab.id)}
            onEdit={onEditVocab}
            onDelete={onDeleteVocab}
          />
        </div>,
        document.body,
      )}
    </div>
  );
};
