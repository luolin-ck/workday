import { ActionIcon, Menu, UnstyledButton } from '@mantine/core';
import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import { Hint } from './ui';

export function CatalogListItem({ className, buttonId, name, description, meta, typeLabel, icon, status, onOpen, inlineActions = false, children }: {
  className?: string;
  buttonId?: string;
  name: string;
  description: string;
  meta?: string;
  typeLabel?: string;
  icon: ReactNode;
  status: { icon: IconName; label: string; iconOnly?: boolean };
  onOpen: () => void;
  inlineActions?: boolean;
  children?: ReactNode;
}) {
  const summary = `${typeLabel ? typeLabel + ' · ' : ''}${description} · ${status.label}`;
  const indicator = <span className="plugin-item-summary-status" role="img" aria-label={status.label}>
    <Icon name={status.icon} size={status.iconOnly ? 'md' : 'sm'} />{!status.iconOnly && status.label}
  </span>;
  return <article className={className ? `plugin-list-item ${className}` : 'plugin-list-item'} role="listitem">
    <Hint label={[name, summary, meta].filter(Boolean).join('\n')} className="plugin-item-tooltip" interactive>
      <UnstyledButton id={buttonId} type="button" className="plugin-item-main" aria-label={`查看 ${name}`}
        aria-description={summary} onClick={onOpen}>
        <span className="plugin-item-icon">{icon}</span>
        <span className="plugin-item-copy">
          <span className="plugin-item-title">{name}</span>
          <span className="plugin-item-summary">
            <span className="plugin-item-description">{description}</span>
            {!status.iconOnly && indicator}
          </span>
        </span>
        {status.iconOnly && indicator}
      </UnstyledButton>
    </Hint>
    {children === undefined ? null : inlineActions ? <div className="plugin-item-actions" role="group" aria-label={`${name}操作`}>{children}</div> : <div className="plugin-item-end">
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
