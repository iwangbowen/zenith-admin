import { createContext, useContext } from 'react';

export type PublicOutletContext = {
  openLogin: () => void;
  openRegister: () => void;
};

export const MemberPublicLayoutContext = createContext<PublicOutletContext | null>(null);

export function usePublicLayoutContext(): PublicOutletContext {
  const context = useContext(MemberPublicLayoutContext);
  if (!context) {
    throw new Error('usePublicLayoutContext 必须在 PublicLayout 内使用');
  }
  return context;
}
