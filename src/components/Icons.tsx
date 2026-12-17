import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

const baseProps = (size = 15): React.SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});

export const IconUndo: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </svg>
);

export const IconRedo: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="m15 14 5-5-5-5" />
    <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
  </svg>
);

export const IconRecord: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
  </svg>
);

export const IconExport: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M12 3v12" />
    <path d="m7 8 5-5 5 5" />
    <path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
  </svg>
);

export const IconGauge: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="m12 14 4-4" />
    <path d="M3.34 19a10 10 0 1 1 17.32 0" />
  </svg>
);

export const IconSun: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </svg>
);

export const IconMoon: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
  </svg>
);

export const IconPlay: React.FC<IconProps> = ({ size }) => (
  <svg width={size ?? 15} height={size ?? 15} viewBox="0 0 24 24" fill="currentColor">
    <path d="M7 5.2v13.6a1 1 0 0 0 1.5.86l11-6.8a1 1 0 0 0 0-1.72l-11-6.8A1 1 0 0 0 7 5.2Z" />
  </svg>
);

export const IconPause: React.FC<IconProps> = ({ size }) => (
  <svg width={size ?? 15} height={size ?? 15} viewBox="0 0 24 24" fill="currentColor">
    <rect x="6" y="4" width="4.5" height="16" rx="1.2" />
    <rect x="13.5" y="4" width="4.5" height="16" rx="1.2" />
  </svg>
);

export const IconCursor: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="m4 4 6.5 16 2.5-6.5L19.5 11 4 4Z" />
  </svg>
);

export const IconScissors: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
  </svg>
);

export const IconTrash: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
  </svg>
);

export const IconSnowflake: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93 4.93 19.07" />
  </svg>
);

export const IconMagnet: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15" />
  </svg>
);

export const IconZoomIn: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5M11 8v6M8 11h6" />
  </svg>
);

export const IconCube3D: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
    <path d="M12 12 4 7.5M12 12l8-4.5M12 12v9" />
  </svg>
);

export const IconSparkles: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconClose: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

export const IconFolder: React.FC<IconProps> = ({ size }) => (
  <svg {...baseProps(size)}>
    <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z" />
  </svg>
);
