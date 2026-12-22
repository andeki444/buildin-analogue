import type { ReactNode } from 'react';
import WorkspaceApp from '../../ui/WorkspaceApp';

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <>{children}<WorkspaceApp/></>;
}
