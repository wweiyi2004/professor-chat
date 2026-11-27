import type { CSSProperties } from 'react'

export type V2IconName =
  | 'brand'
  | 'sidebar'
  | 'menu'
  | 'plus'
  | 'edit'
  | 'search'
  | 'library'
  | 'chat'
  | 'folder'
  | 'doc'
  | 'clip'
  | 'spark'
  | 'globe'
  | 'arrow-up'
  | 'stop'
  | 'copy'
  | 'refresh'
  | 'chev-down'
  | 'chev-right'
  | 'chev-left'
  | 'close'
  | 'check'
  | 'palette'
  | 'moon'
  | 'sun'
  | 'settings'
  | 'cpu'
  | 'brain'
  | 'plug'
  | 'database'
  | 'shield'
  | 'more'
  | 'list'
  | 'share'
  | 'alert'
  | 'trash'
  | 'download'
  | 'upload'
  | 'mic'
  | 'volume'
  | 'link'
  | 'pin'
  | 'external'
  | 'image'

type IconProps = {
  name: V2IconName
  size?: number
  className?: string
  style?: CSSProperties
}

export const V2Icon = ({ name, size = 16, className, style }: IconProps) => {
  const stroke = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.65,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    className,
    style: { flex: 'none', display: 'inline-block', verticalAlign: 'middle', ...style },
    'aria-hidden': true as const,
  }

  switch (name) {
    case 'brand':
      return (
        <svg {...common} {...stroke} strokeWidth={1.8}>
          <path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v17H7a2.5 2.5 0 0 0-2.5 2V5.5Z" />
          <path d="M4.5 18.5A2.5 2.5 0 0 1 7 16h12.5" />
          <path d="M9.5 7.5h6" />
          <path d="M9.5 11h4" />
        </svg>
      )
    case 'sidebar':
      return (
        <svg {...common} {...stroke}>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M9 4v16" />
        </svg>
      )
    case 'menu':
      return (
        <svg {...common} {...stroke} strokeWidth={1.75}>
          <path d="M4 7h16" />
          <path d="M4 12h12" />
          <path d="M4 17h16" />
        </svg>
      )
    case 'plus':
      return (
        <svg {...common} {...stroke} strokeWidth={1.75}>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
      )
    case 'edit':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      )
    case 'search':
      return (
        <svg {...common} {...stroke}>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
      )
    case 'library':
      return (
        <svg {...common} {...stroke}>
          <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19v20H6.5a2.5 2.5 0 0 1 0-5H19" />
        </svg>
      )
    case 'chat':
      return (
        <svg {...common} {...stroke}>
          <path d="M21 12a8.5 8.5 0 0 1-8.5 8.5c-1.4 0-2.7-.3-3.9-.9L4 21l1.4-4.2A8.5 8.5 0 1 1 21 12Z" />
        </svg>
      )
    case 'folder':
      return (
        <svg {...common} {...stroke}>
          <path d="M3 7a2 2 0 0 1 2-2h4.6a2 2 0 0 1 1.5.7L12.6 7H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
        </svg>
      )
    case 'doc':
      return (
        <svg {...common} {...stroke}>
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
          <path d="M14 3v5h5" />
          <path d="M9 13h6" />
          <path d="M9 17h4" />
        </svg>
      )
    case 'clip':
      return (
        <svg {...common} {...stroke}>
          <path d="m21.44 11.05-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.49-8.49a3.5 3.5 0 1 1 4.95 4.95l-8.49 8.49a1.5 1.5 0 1 1-2.12-2.12l7.78-7.78" />
        </svg>
      )
    case 'spark':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 3c.9 4.2 2.8 6.1 7 7-4.2.9-6.1 2.8-7 7-.9-4.2-2.8-6.1-7-7 4.2-.9 6.1-2.8 7-7Z" />
        </svg>
      )
    case 'globe':
      return (
        <svg {...common} {...stroke}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3.6 9h16.8" />
          <path d="M3.6 15h16.8" />
          <path d="M12 3a13.5 13.5 0 0 0 0 18" />
          <path d="M12 3a13.5 13.5 0 0 1 0 18" />
        </svg>
      )
    case 'arrow-up':
      return (
        <svg {...common} {...stroke} strokeWidth={2}>
          <path d="M12 19V5" />
          <path d="m6 11 6-6 6 6" />
        </svg>
      )
    case 'stop':
      return (
        <svg {...common} fill="currentColor">
          <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" />
        </svg>
      )
    case 'copy':
      return (
        <svg {...common} {...stroke}>
          <rect x="9" y="9" width="11" height="11" rx="2.5" />
          <path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1" />
        </svg>
      )
    case 'refresh':
      return (
        <svg {...common} {...stroke}>
          <path d="M20 11a8 8 0 1 0 1.4 4.5" />
          <path d="M20 4v7h-7" />
        </svg>
      )
    case 'chev-down':
      return (
        <svg {...common} {...stroke} strokeWidth={1.8}>
          <path d="m6 9 6 6 6-6" />
        </svg>
      )
    case 'chev-right':
      return (
        <svg {...common} {...stroke} strokeWidth={1.8}>
          <path d="m9 6 6 6-6 6" />
        </svg>
      )
    case 'chev-left':
      return (
        <svg {...common} {...stroke} strokeWidth={1.8}>
          <path d="m15 6-6 6 6 6" />
        </svg>
      )
    case 'close':
      return (
        <svg {...common} {...stroke} strokeWidth={1.75}>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      )
    case 'check':
      return (
        <svg {...common} {...stroke} strokeWidth={2}>
          <path d="M5 12.5 10 17.5 19 6.5" />
        </svg>
      )
    case 'palette':
      return (
        <svg {...common} {...stroke}>
          <circle cx="13.5" cy="6.5" r=".7" fill="currentColor" />
          <circle cx="17.5" cy="10.5" r=".7" fill="currentColor" />
          <circle cx="8.5" cy="7.5" r=".7" fill="currentColor" />
          <circle cx="6.5" cy="12.5" r=".7" fill="currentColor" />
          <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c1.2 0 2-.8 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.2c2.7 0 4.8-2.1 4.8-4.7C22 5.9 17.5 2 12 2Z" />
        </svg>
      )
    case 'moon':
      return (
        <svg {...common} {...stroke}>
          <path d="M20.2 14.8A8.5 8.5 0 1 1 9.2 3.8a6.8 6.8 0 0 0 11 11Z" />
        </svg>
      )
    case 'sun':
      return (
        <svg {...common} {...stroke}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...common} {...stroke}>
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
          <circle cx="16" cy="7" r="2" />
          <circle cx="10" cy="17" r="2" />
        </svg>
      )
    case 'cpu':
      return (
        <svg {...common} {...stroke}>
          <rect x="6" y="6" width="12" height="12" rx="2.5" />
          <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
        </svg>
      )
    case 'brain':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 5a3.5 3.5 0 0 0-6.5 1.8A3 3 0 0 0 4 12a3 3 0 0 0 1.8 5.2A3.5 3.5 0 0 0 12 19V5Z" />
          <path d="M12 5a3.5 3.5 0 0 1 6.5 1.8A3 3 0 0 1 20 12a3 3 0 0 1-1.8 5.2A3.5 3.5 0 0 1 12 19" />
        </svg>
      )
    case 'plug':
      return (
        <svg {...common} {...stroke}>
          <path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8ZM12 16v5" />
        </svg>
      )
    case 'database':
      return (
        <svg {...common} {...stroke}>
          <ellipse cx="12" cy="6" rx="8" ry="3" />
          <path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6" />
          <path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
        </svg>
      )
    case 'shield':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" />
          <path d="m9.5 12 1.8 1.8 3.4-3.6" />
        </svg>
      )
    case 'more':
      return (
        <svg {...common} fill="currentColor">
          <circle cx="6" cy="12" r="1.4" />
          <circle cx="12" cy="12" r="1.4" />
          <circle cx="18" cy="12" r="1.4" />
        </svg>
      )
    case 'list':
      return (
        <svg {...common} {...stroke}>
          <path d="M8 6h12M8 12h12M8 18h8M4 6h.01M4 12h.01M4 18h.01" />
        </svg>
      )
    case 'share':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 15V4M8 8l4-4 4 4" />
          <path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
        </svg>
      )
    case 'alert':
      return (
        <svg {...common} {...stroke}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v5M12 16.5h.01" />
        </svg>
      )
    case 'trash':
      return (
        <svg {...common} {...stroke}>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M9 7V4h6v3" />
        </svg>
      )
    case 'download':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 4v11M8 11l4 4 4-4M5 19h14" />
        </svg>
      )
    case 'upload':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 15V4M8 8l4-4 4 4M5 19h14" />
        </svg>
      )
    case 'mic':
      return (
        <svg {...common} {...stroke}>
          <rect x="9" y="3.5" width="6" height="10.5" rx="3" />
          <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6" />
        </svg>
      )
    case 'volume':
      return (
        <svg {...common} {...stroke}>
          <path d="M5 9.5h3.5L13 5.5v13l-4.5-4H5z" />
          <path d="M16.5 9a4.2 4.2 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11" />
        </svg>
      )
    case 'link':
      return (
        <svg {...common} {...stroke}>
          <path d="M10 14a4.5 4.5 0 0 0 6.4 0l2.4-2.4a4.5 4.5 0 0 0-6.4-6.4L11 6.6" />
          <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-2.4 2.4a4.5 4.5 0 1 0 6.4 6.4L13 17.4" />
        </svg>
      )
    case 'pin':
      return (
        <svg {...common} {...stroke}>
          <path d="M12 20.5s6.5-5.6 6.5-10.5a6.5 6.5 0 1 0-13 0c0 4.9 6.5 10.5 6.5 10.5Z" />
          <circle cx="12" cy="10" r="2.2" />
        </svg>
      )
    case 'external':
      return (
        <svg {...common} {...stroke}>
          <path d="M14 5h5v5M19 5l-8.5 8.5M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
        </svg>
      )
    case 'image':
      return (
        <svg {...common} {...stroke}>
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 15-4.5-4.5L7 20" />
        </svg>
      )
  }
}
