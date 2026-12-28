import { Moon, Sun } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { useTheme } from '../context/ThemeContext';

export default function ThemeToggle({ className = '' }: { className?: string }) {
  const { resolved, toggle } = useTheme();
  const { t } = useI18n();
  const dark = resolved === 'dark';
  return (
    <button
      type="button"
      className={`theme-toggle ${className}`.trim()}
      onClick={toggle}
      title={dark ? t('settings.themeLight') : t('settings.themeDark')}
      aria-label={dark ? t('settings.themeLight') : t('settings.themeDark')}
    >
      {dark ? <Sun size={16} strokeWidth={2} /> : <Moon size={16} strokeWidth={2} />}
    </button>
  );
}
