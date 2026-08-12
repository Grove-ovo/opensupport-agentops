import { Globe } from 'lucide-react';
import { useLocale } from '../locales/index.js';

export function LanguageSwitcher() {
  const { locale, setLocale, t } = useLocale();
  const targetLocale = locale === 'en' ? 'zh' : 'en';
  const toggle = () => setLocale(targetLocale);
  return (
    <button
      className="icon-button language-switcher"
      type="button"
      onClick={toggle}
      title={t(targetLocale === 'zh' ? 'lang.switch.zh' : 'lang.switch.en')}
      aria-label={t('lang.aria')}
    >
      <Globe size={17} />
      <span>{t(targetLocale === 'zh' ? 'lang.zh' : 'lang.en')}</span>
    </button>
  );
}
