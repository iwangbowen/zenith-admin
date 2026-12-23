import { Suspense, useContext, useState, type ReactNode } from 'react';
import { Button, Typography } from '@douyinfe/semi-ui';
import type { CanonicalEntityRef } from '@zenith/shared/platform';
import { useNavigate } from '@tanstack/react-router';
import { entityDetailRoute, entityTypeLabel } from '@/utils/entity-relations';
import { usePageLocation } from '@/lib/page-route-context';
import { beginEntityRelationNavigation, EntityNavigationContext, entityRelationSourceUrl } from './entity-navigation';
import { useEntityAccessKey } from '@/hooks/queries/entity-relations';
import { EntityContextSheet } from './EntityRelationButton';

export default function EntityRefBadge({
  entityRef,
  capabilities,
  onOpen,
  children,
}: {
  readonly entityRef: CanonicalEntityRef;
  readonly capabilities: { view: boolean; open: boolean };
  /** Custom open action; when provided it replaces navigation and the local relation sheet. */
  readonly onOpen?: (entityRef: CanonicalEntityRef) => void;
  readonly children?: ReactNode;
}) {
  const navigate = useNavigate();
  const location = usePageLocation();
  const openEntity = useContext(EntityNavigationContext);
  const accessKey = JSON.stringify(useEntityAccessKey());
  const [open, setOpen] = useState(false);
  const title = children ?? `${entityTypeLabel(entityRef.type)} #${entityRef.key}`;
  if (!capabilities.view) return null;
  if (!capabilities.open) return <Typography.Text>{title}</Typography.Text>;
  return (
    <>
      <Button
        theme="borderless"
        size="small"
        style={{ maxWidth: '100%', paddingLeft: 0, justifyContent: 'flex-start' }}
        onClick={(event) => {
          event.stopPropagation();
          if (onOpen) {
            onOpen(entityRef);
            return;
          }
          if (openEntity) {
            openEntity(entityRef);
            return;
          }
          const route = entityDetailRoute(entityRef);
          if (route) {
            beginEntityRelationNavigation(
              {
                url: entityRelationSourceUrl(location),
                locationKey: location.key,
                state: location.state,
                kind: 'page',
                pageScrollTop: document.querySelector<HTMLElement>('.admin-content')?.scrollTop ?? 0,
              },
              route,
              accessKey,
              location.pathname,
            );
            void navigate({ href: route }).catch(() => {});
            return;
          }
          setOpen(true);
        }}
      >
        <Typography.Text ellipsis={{ showTooltip: true }} style={{ color: 'inherit' }}>
          {title}
        </Typography.Text>
      </Button>
      {open && (
        <Suspense fallback={null}>
          <EntityContextSheet entityRef={entityRef} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
