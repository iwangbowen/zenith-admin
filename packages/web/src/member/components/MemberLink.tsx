import type { ComponentPropsWithoutRef, MouseEvent, ReactNode } from 'react';
import { useRouter } from '@tanstack/react-router';
import type { MemberRouter } from '../router';

interface MemberLinkProps extends Omit<ComponentPropsWithoutRef<'a'>, 'href'> {
  to: string;
  children?: ReactNode;
}

/** 会员入口的内部链接：使用原生 Router 处理 SPA 导航，同时保留普通 a 标签语义。 */
export function MemberLink({ to, onClick, children, ...rest }: MemberLinkProps) {
  const router = useRouter<MemberRouter>();
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    void router.navigate({ href: to }).catch(() => {});
  };
  return (
    <a {...rest} href={to} onClick={handleClick}>
      {children}
    </a>
  );
}
