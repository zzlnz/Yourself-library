import { getTopicMeta } from '../data/rulesAndMilestones';
import type { CustomTopicDef, TopicKey } from '../types/lexiscope';

interface TopicEmblemProps {
  topic: TopicKey;
  customTopics?: CustomTopicDef[];
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES = {
  sm: 'w-9 h-9 rounded-xl',
  md: 'w-12 h-12 rounded-2xl',
  lg: 'w-16 h-16 rounded-2xl',
};

const ICON_SIZES = {
  sm: 20,
  md: 26,
  lg: 34,
};

/**
 * 现代科普杂志编辑风：六大科普主题专属极简线条 SVG 徽章
 */
export function TopicEmblem({ topic, customTopics = [], size = 'md', className = '' }: TopicEmblemProps) {
  const meta = getTopicMeta(topic, customTopics);
  const px = ICON_SIZES[size];

  return (
    <div
      className={`shrink-0 inline-flex items-center justify-center border ${SIZE_CLASSES[size]} ${className}`}
      style={{
        backgroundColor: meta.softBg,
        borderColor: `color-mix(in srgb, ${meta.color} 26%, transparent)`,
        color: meta.color,
      }}
      aria-hidden="true"
      title={meta.label}
    >
      <svg width={px} height={px} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        {topic === 'space' && (
          <>
            <circle cx="16" cy="16" r="5.5" />
            <ellipse cx="16" cy="16" rx="12.5" ry="4.8" transform="rotate(-28 16 16)" />
            <circle cx="25.5" cy="9.5" r="1.4" fill="currentColor" stroke="none" />
          </>
        )}
        {topic === 'ocean' && (
          <>
            <path d="M4 13c2.5-2.6 5.5-2.6 8 0s5.5 2.6 8 0 5.5-2.6 8 0" />
            <path d="M4 19.5c2.5-2.6 5.5-2.6 8 0s5.5 2.6 8 0 5.5-2.6 8 0" opacity="0.72" />
            <path d="M8 25c2.2-1.8 4.8-1.8 7 0s4.8 1.8 7 0" opacity="0.45" />
            <circle cx="22.5" cy="7.5" r="2" />
          </>
        )}
        {topic === 'disaster' && (
          <>
            <path d="M4 23l6.5-11 4.5 6.5 4-9.5L28 23" />
            <path d="M4 26h24" opacity="0.45" />
            <path d="M16 5v3" />
            <path d="M12.5 6.5l1.5 2" opacity="0.7" />
            <path d="M19.5 6.5l-1.5 2" opacity="0.7" />
          </>
        )}
        {topic === 'engineering' && (
          <>
            <circle cx="16" cy="16" r="4.5" />
            <circle cx="16" cy="16" r="9.5" strokeDasharray="3.2 3.2" />
            <path d="M16 3.5v3M16 25.5v3M3.5 16h3M25.5 16h3" />
          </>
        )}
        {topic === 'ancient' && (
          <>
            <path d="M4.5 24.5L16 6.5l11.5 18H4.5z" />
            <path d="M16 6.5v18" opacity="0.55" />
            <path d="M10.5 16h11" opacity="0.6" />
            <path d="M7.5 20.5h17" opacity="0.4" />
          </>
        )}
        {topic === 'science' && (
          <>
            <ellipse cx="16" cy="16" rx="11" ry="4.5" transform="rotate(35 16 16)" />
            <ellipse cx="16" cy="16" rx="11" ry="4.5" transform="rotate(-35 16 16)" />
            <circle cx="16" cy="16" r="2.2" fill="currentColor" stroke="none" />
          </>
        )}
        {topic === 'story' && (
          <>
            <path d="M5.5 8.5c3.5-1.5 7-1 10.5 1.5 3.5-2.5 7-3 10.5-1.5v15c-3.5-1.5-7-1-10.5 1.5-3.5-2.5-7-3-10.5-1.5v-15z" />
            <path d="M16 10v15" opacity="0.65" />
          </>
        )}
        {topic === 'comic' && (
          <>
            <path d="M6.5 7.5h19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H14l-5.5 4v-4H6.5a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2z" />
            <path d="M11 13h10M11 16.5h6.5" opacity="0.7" />
          </>
        )}
        {topic === 'general' && (
          <>
            <circle cx="16" cy="16" r="10.5" />
            <polygon points="16,9.5 19.2,16 16,22.5 12.8,16" />
            <circle cx="16" cy="16" r="1.4" fill="currentColor" stroke="none" />
          </>
        )}
      </svg>
    </div>
  );
}
