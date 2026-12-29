const PATHS = {
  library: 'M4 5h7v14H4zM13 5h7v6h-7zM13 15h7v4h-7z',
  archive: 'M4 4h16v5H4zM6 9v11h12V9M10 13h4',
  members:
    'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M3 20c0-4 2.5-6 6-6s6 2 6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c2 .8 3 2.7 3 5.5',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6',
  presentation: 'M4 5h16v11H4zM12 16v4M8 20h8',
  collapse: 'M11 6l-6 6 6 6M19 6l-6 6 6 6',
  expand: 'M5 6l6 6-6 6M13 6l6 6-6 6',
  light:
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  dark: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z',
  system: 'M5 5h14v10H5zM2 19h20',
} as const;

/** An icon of the side menu; the text beside it names the control. */
export function MenuIcon({ name }: { readonly name: keyof typeof PATHS }) {
  return (
    <svg className="menu-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
