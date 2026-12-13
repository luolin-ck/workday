import { ActionIcon, Menu, UnstyledButton } from '@mantine/core';
import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import { Hint } from './ui';

export function CatalogListItem({ className, buttonId, name, description, meta, icon, status, onOpen, inlineActions = false, children }: {
  className?: string;
  buttonId?: string;
  name: string;
  description: string;
  meta: string;
  icon: ReactNode;
  status: { icon: IconName; label: string };
  onOpen: () => void;
  inlineActions?: boolean;
  children: ReactNode;
}) {
  const summary = `${description} · ${status.label}`;
  return <article className={className ? `plugin-list-item ${className}` : 'plugin-list-item'} role="listitem">
    <Hint label={[name, summary, meta].filter(Boolean).join('\n')} className="plugin-item-tooltip" interactive>
      <UnstyledButton id={buttonId} type="button" className="plugin-item-main" aria-label={`查看 ${name}`}
        aria-description={summary} onClick={onOpen}>
        <span className="plugin-item-icon">{icon}</span>
        <span className="plugin-item-copy">
          <span className="plugin-item-title">{name}</span>
          <span className="plugin-item-summary">
            <span className="plugin-item-description">{description}</span>
            <span className="plugin-item-summary-status" role="img" aria-label={status.label}>
              <Icon name={status.icon} size="sm" />{status.label}
            </span>
          </span>
        </span>
      </UnstyledButton>
    </Hint>
    {inlineActions ? <div className="plugin-item-actions" role="group" aria-label={`${name}操作`}>{children}</div> : <div className="plugin-item-end">
      <Menu position="bottom-end" withinPortal width="var(--size-pluginListMenu)">
        <Menu.Target>
          <ActionIcon type="button" className="plugin-item-more" size="var(--size-pluginListAction)" aria-label={`更多操作 ${name}`}>
            <Icon name="ellipsis" size="md" />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown className="plugin-item-menu">
          {meta && <Menu.Label>{meta}</Menu.Label>}
          {children}
        </Menu.Dropdown>
      </Menu>
    </div>}
  </article>;
}
