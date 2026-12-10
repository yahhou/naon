import React from 'react';
import { PlusCircle, Search, Copy } from 'lucide-react';

interface SelectionToolbarProps {
  position: { top: number; left: number } | null;
  selectedText: string;
  onRegisterExpression: (text: string) => void;
  onLookup: (text: string) => void;
  onClose: () => void;
}

export const SelectionToolbar: React.FC<SelectionToolbarProps> = ({
  position,
  selectedText,
  onRegisterExpression,
  onLookup,
  onClose,
}) => {
  if (!position || !selectedText.trim()) return null;

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(selectedText);
    onClose();
  };

  return (
    <div
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
        transform: 'translate(-50%, -100%) translateY(-10px)',
      }}
      className="fixed z-50 flex items-center gap-1 p-1 bg-stone-900/95 text-stone-100 rounded-xl shadow-2xl border border-stone-700 text-xs backdrop-blur-md animate-in fade-in zoom-in-95 duration-150"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        onClick={() => {
          onRegisterExpression(selectedText);
          onClose();
        }}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-stone-800 text-stone-200 font-medium transition-colors"
        title="Save as expression"
      >
        <PlusCircle className="w-3.5 h-3.5" />
        Save Expression
      </button>

      <span className="w-px h-3.5 bg-stone-700" />

      <button
        onClick={() => {
          onLookup(selectedText);
          onClose();
        }}
        className="flex items-center gap-1 px-2 py-1.5 rounded-lg hover:bg-stone-800 text-stone-300 hover:text-white transition-colors"
        title="Look up in dictionary"
      >
        <Search className="w-3.5 h-3.5" />
        Look Up
      </button>

      <button
        onClick={handleCopy}
        className="p-1.5 rounded-lg hover:bg-stone-800 text-stone-300 hover:text-white transition-colors"
        title="Copy text"
      >
        <Copy className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
