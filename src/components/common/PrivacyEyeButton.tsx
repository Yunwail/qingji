import { Eye, EyeOff } from 'lucide-react';

interface PrivacyEyeButtonProps {
  hidden: boolean;
  onToggle: () => void;
  variant?: 'onDark' | 'onLight';
  className?: string;
}

/**
 * 统一的小眼睛隐私开关按钮：点击切换总金额显示/隐藏（全局同步并记住偏好）。
 */
export function PrivacyEyeButton({
  hidden,
  onToggle,
  variant = 'onDark',
  className = ''
}: PrivacyEyeButtonProps) {
  const toneClass =
    variant === 'onDark'
      ? 'text-white/80 hover:text-white hover:bg-white/15 active:bg-white/25'
      : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      aria-label={hidden ? '显示金额' : '隐藏金额'}
      title={hidden ? '显示金额' : '隐藏金额'}
      className={`p-1 rounded-lg transition inline-flex items-center justify-center shrink-0 ${toneClass} ${className}`}
    >
      {hidden ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
    </button>
  );
}

/** 金额遮罩辅助：隐藏时显示等宽星号 */
export function maskAmount(formattedText: string, hidden: boolean): string {
  return hidden ? '****' : formattedText;
}
