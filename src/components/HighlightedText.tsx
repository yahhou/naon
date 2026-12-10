import React from 'react';

export const HighlightedText: React.FC<{
  text: string;
  className?: string;
}> = ({ text, className }) => <span className={className}>{text}</span>;

export const HighlightedTextarea: React.FC<{
  value: string;
  onChange: (value: string) => void;
  rows: number;
  className: string;
  placeholder?: string;
  required?: boolean;
  ariaLabel: string;
  inputRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
}> = ({ value, onChange, rows, className, placeholder, required, ariaLabel, inputRef }) => (
  <textarea
    ref={inputRef}
    rows={rows}
    required={required}
    value={value}
    onChange={(event) => onChange(event.target.value)}
    aria-label={ariaLabel}
    placeholder={placeholder}
    className={`${className} caret-amber-600 selection:bg-amber-300/40 dark:caret-amber-300`}
  />
);
