import React from 'react';
import { BookOpen, Moon, Sun, Coffee, Library, StickyNote, Settings as SettingsIcon, Dumbbell, BarChart3 } from 'lucide-react';
import { Book, ReadingSettings } from '../types';

export type ActiveTab = 'library' | 'reader' | 'vocabulary' | 'training' | 'status' | 'settings';

/** Per-tab theme colour for the nav icon of that tab. */
const TAB_COLORS: Record<ActiveTab, string> = {
  library: '#477A65',
  reader: '#3976B9',
  vocabulary: '#C49A36',
  training: '#B4524E',
  status: '#B9BDC4',
  settings: '#83827E',
};

/** hex → rgba(…) so the same colour can be reused as a translucent tint. */
function colorWithAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

interface NavbarProps {
  activeTab: ActiveTab;
  currentBook: Book | null;
  settings: ReadingSettings;
  onSelectTab: (tab: ActiveTab) => void;
  onToggleTheme: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  currentBook,
  settings,
  onSelectTab,
  onToggleTheme,
}) => {
  return (
    <header className="sticky top-0 z-40 w-full border-b border-stone-200/80 dark:border-stone-800 bg-white/90 dark:bg-stone-900/90 backdrop-blur-md transition-colors">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
        {/* Brand wordmark */}
        <button
          onClick={() => onSelectTab('library')}
          className="text-xl font-serif font-bold tracking-tight text-stone-900 dark:text-stone-100 hover:text-stone-700 dark:hover:text-stone-300 transition-colors whitespace-nowrap shrink-0"
        >
          Naon
        </button>

        {/* Clean icon navigation — scrolls instead of clipping on narrow phones. */}
        <nav className="tab-nav-scroll flex min-w-0 flex-1 items-center justify-start gap-0.5 sm:justify-center sm:gap-1">
          {([
            { tab: 'library', icon: Library, title: 'Library' },
            { tab: 'reader', icon: BookOpen, title: 'Reader' },
            { tab: 'vocabulary', icon: StickyNote, title: 'Vocabulary' },
            { tab: 'training', icon: Dumbbell, title: 'Training' },
            { tab: 'status', icon: BarChart3, title: 'Status' },
            { tab: 'settings', icon: SettingsIcon, title: 'Settings' },
          ] as const).map(({ tab, icon: Icon, title }) => {
            const color = TAB_COLORS[tab];
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                onClick={() => onSelectTab(tab)}
                title={title}
                // Inline style so the tab's own colour (readable on dark too)
                // comes through in both states; hover only tints the background.
                style={{
                  color: active ? color : colorWithAlpha(color, 0.8),
                  backgroundColor: active ? colorWithAlpha(color, 0.15) : undefined,
                }}
                className={`p-1.5 sm:p-2 rounded-lg transition-colors hover:bg-stone-100 dark:hover:bg-stone-800 ${
                  active ? 'font-semibold' : ''
                }`}
              >
                <Icon className="w-5 h-5 sm:w-6 sm:h-6" />
              </button>
            );
          })}
        </nav>

        {/* Current Book & Theme Toggle. Fixed width from md up so showing or
            hiding the book pill never shifts the centred tab row. */}
        <div className="flex items-center gap-2 shrink-0 md:w-[200px] md:justify-end">
          {currentBook && activeTab !== 'reader' && (
            <button
              onClick={() => onSelectTab('reader')}
              className="hidden md:flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 hover:bg-stone-200 dark:hover:bg-stone-700 transition-colors truncate max-w-[150px]"
              title={`Reading: ${currentBook.title}`}
            >
              <BookOpen className="w-3.5 h-3.5 shrink-0 text-stone-500" />
              <span className="truncate">{currentBook.title}</span>
            </button>
          )}

          <button
            onClick={onToggleTheme}
            className="p-2 rounded-lg text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
            title="Switch theme (Sepia / Light / Dark)"
          >
            {settings.theme === 'dark' ? (
              <Sun className="w-4 h-4" />
            ) : settings.theme === 'sepia' ? (
              <Coffee className="w-4 h-4 text-amber-700" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
};
