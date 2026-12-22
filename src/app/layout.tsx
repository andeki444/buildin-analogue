import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Дубль — сценарии и идеи',
  description: 'Рабочее пространство для совместного написания сценариев роликов и разработки идей.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="ru" suppressHydrationWarning><body>{children}</body></html>;
}
