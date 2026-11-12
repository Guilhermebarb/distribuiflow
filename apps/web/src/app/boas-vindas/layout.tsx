import { dfFonts } from '@/lib/fonts';

export default function WelcomeLayout({ children }: { children: React.ReactNode }) {
  return <div className={dfFonts}>{children}</div>;
}
