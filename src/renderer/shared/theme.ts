// Sizes are CSS lengths. Ratios and weights are unitless strings.
const monoPalette = {
  "frame": "#f3f3f0",
  "app-surface": "#f3f3f0",
  "canvas": "#f3f3f0",
  "surface": "#ffffff",
  "surface-subtle": "#f7f7f4",
  "surface-soft": "#efefeb",
  "surface-selected": "#ebebe6",
  "surface-strong": "#e6e6e0",
  "button": "#ffffff",
  "button-hover": "#efefeb",
  "input": "#ffffff",
  "composer-background": "#ffffff",
  "text": "#1f1f1c",
  "soft-text": "#45453f",
  "muted": "#6b6b64",
  "faint-text": "#8a8a82",
  "border": "#e3e3de",
  "border-subtle": "#ecece8",
  "border-strong": "#d4d4cd",
  "border-hover": "#b9b9b1",
  "mint": "#1f1f1c",
  "mint-dark": "#ebebe6",
  "accent-hover": "#3a3a35",
  "accent-text": "#1f1f1c",
  "accent-ink": "#ffffff",
  "accent-shadow": "#1f1f1c0d",
  "accent-divider": "#ffffff40",
  "nav-selected": "color-mix(in srgb, var(--text) 6%, transparent)",
  "danger": "#b4412f",
  "priority-p0-text": "#b4412f",
  "priority-p0-background": "#f7e5e0",
  "priority-p1-text": "#8a5a00",
  "priority-p1-background": "#f5ead2",
  "priority-p2-text": "#6b6b64",
  "priority-p2-background": "transparent",
  "rest-text": "#3f6b4e",
  "rest-background": "#e8f0ea",
  "work-text": "#8a5426",
  "work-background": "#f5ebe0",
  "day-hover": "#f3f3ef",
  "weekend-background": "#fafaf8",
  "day-background": "transparent",
  "day-card": "#ffffff",
  "day-card-hover": "#f7f7f4",
  "deadline-underlay": "#8a5a0014",
  "deadline-stripe": "#ffffffa6",
  "activity-1": "#e6e6e0",
  "activity-2": "#c2c2b9",
  "activity-3": "#86867d",
  "activity-4": "#3a3a35",
  "notice-background": "#f6f4ec",
  "notice-border": "#e6e0cc",
  "notice-text": "#5c5236",
  "error-background": "#fbefeb",
  "error-border": "#efcfc5",
  "error-text": "#93402e",
  "panel-shadow": "#1f1f1c0a",
  "modal-background": "#ffffff",
  "modal-backdrop": "#1f1f1c40",
  "modal-shadow": "#1f1f1c2e",
  "message-background": "#f3f3ef",
  "message-info-background": "#1f1f1c",
  "message-info-text": "#f3f3f0",
  "message-info-muted": "#a8a8a0",
  "message-info-border": "#3a3a35",
  "message-info-cache": "#8fc3a0",
  "art-accent": "#a8865a",
  "art-accent-soft": "#a8865a26"
};

const darkPalette: Palette = {
  "frame": "#111214",
  "app-surface": "#111214",
  "canvas": "#111214",
  "surface": "#18191c",
  "surface-subtle": "#141518",
  "surface-soft": "#1e1f23",
  "surface-selected": "#26282d",
  "surface-strong": "#2a2c31",
  "button": "#1e1f23",
  "button-hover": "#26282d",
  "input": "#18191c",
  "composer-background": "#18191c",
  "text": "#ececea",
  "soft-text": "#c9c9c4",
  "muted": "#9b9b95",
  "faint-text": "#75756f",
  "border": "#2b2d32",
  "border-subtle": "#232529",
  "border-strong": "#3a3d43",
  "border-hover": "#55585f",
  "mint": "#ececea",
  "mint-dark": "#26282d",
  "accent-hover": "#ffffff",
  "accent-text": "#f4f4f2",
  "accent-ink": "#18191c",
  "accent-shadow": "#ffffff0e",
  "accent-divider": "#18191c40",
  "nav-selected": "color-mix(in srgb, var(--text) 8%, transparent)",
  "danger": "#e8836f",
  "priority-p0-text": "#ef9583",
  "priority-p0-background": "#3a2420",
  "priority-p1-text": "#e3ba68",
  "priority-p1-background": "#342b19",
  "priority-p2-text": "#9b9b95",
  "priority-p2-background": "transparent",
  "rest-text": "#93c6a3",
  "rest-background": "#1d2a22",
  "work-text": "#e2ab7b",
  "work-background": "#32261b",
  "day-hover": "#1e1f23",
  "weekend-background": "#151619",
  "day-background": "transparent",
  "day-card": "#18191c",
  "day-card-hover": "#1e1f23",
  "deadline-underlay": "#e3ba6814",
  "deadline-stripe": "#ffffff0d",
  "activity-1": "#24262a",
  "activity-2": "#3b3e45",
  "activity-3": "#6c7078",
  "activity-4": "#c8ccd2",
  "notice-background": "#22211b",
  "notice-border": "#3a3628",
  "notice-text": "#d9cfa8",
  "error-background": "#2a1c19",
  "error-border": "#4a2c25",
  "error-text": "#f0a493",
  "panel-shadow": "#00000066",
  "modal-background": "#202226",
  "modal-backdrop": "#00000080",
  "modal-shadow": "#000000a6",
  "message-background": "#1e1f23",
  "message-info-background": "#2a2c31",
  "message-info-text": "#ececea",
  "message-info-muted": "#9b9b95",
  "message-info-border": "#3a3d43",
  "message-info-cache": "#93c6a3",
  "art-accent": "#c9a46e",
  "art-accent-soft": "#c9a46e2e"
};

const lightPanelShadow = '0 1px 2px #1f1f1c0a';
const lightPopupShadow = '0 16px 40px -12px #1f1f1c38, 0 2px 6px #1f1f1c0f';
const lightTooltipShadow = '0 6px 20px -6px #1f1f1c33';
const darkPanelShadow = 'inset 0 1px 0 #ffffff0e, 0 1px 2px #00000066';
const darkPopupShadow = 'inset 0 1px 0 #ffffff12, 0 18px 48px -12px #000000b3';
const darkTooltipShadow = '0 8px 24px -8px #000000b3';

export const themeDefaults = {
  "fontFamily": {
    "body": "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif",
    "mono": "ui-monospace,SFMono-Regular,Menlo,monospace"
  },
  "fontSize": {
    "micro": "11px",
    "tiny": "11px",
    "xs": "11px",
    "sm": "12px",
    "agendaHeading": "12px",
    "chatControl": "12px",
    "chatTitle": "13px",
    "modalTitle": "15px",
    "md": "13px",
    "content": "14px",
    "lg": "15px",
    "xl": "18px",
    "title": "20px",
    "heading": "22px",
    "display": "24px"
  },
  "fontWeight": {
    "medium": "500",
    "semibold": "600",
    "bold": "700"
  },
  "lineHeight": {
    "heading": "1.25",
    "title": "1.35",
    "tight": "1.4",
    "small": "1.45",
    "compact": "1.5",
    "base": "1.55",
    "normal": "1.6",
    "weather": "1.65",
    "relaxed": "1.7",
    "message": "1.75",
    "content": "1.8",
    "empty": "1.9",
    "single": "1",
    "calendarNarrow": "12px",
    "lunar": "15px",
    "count": "16px",
    "projectSelect": "26px",
    "modelSelect": "30px"
  },
  "letterSpacing": {
    "heading": "-.5px",
    "eyebrow": "1.5px"
  },
  "space": {
    "workspaceGutter": "5px",
    "homeColumnGap": "0px",
    "1": "1px",
    "2": "2px",
    "3": "3px",
    "4": "4px",
    "5": "4px",
    "6": "6px",
    "7": "6px",
    "8": "8px",
    "9": "8px",
    "10": "10px",
    "11": "10px",
    "12": "12px",
    "13": "12px",
    "14": "14px",
    "15": "14px",
    "16": "16px",
    "17": "16px",
    "18": "18px",
    "19": "18px",
    "20": "20px",
    "21": "20px",
    "22": "22px",
    "23": "22px",
    "24": "24px",
    "25": "24px",
    "26": "26px",
    "27": "26px",
    "28": "28px",
    "29": "28px",
    "30": "30px"
  },
  "radius": {
    "tick": "1px",
    "xs": "2px",
    "rail": "3px",
    "sm": "4px",
    "small": "4px",
    "compact": "6px",
    "md": "6px",
    "control": "8px",
    "status": "8px",
    "bubble": "10px",
    "card": "10px",
    "panel": "12px",
    "lg": "12px",
    "xl": "999px",
    "round": "50%"
  },
  "border": {
    "thin": "1px",
    "focus": "2px",
    "focusOffset": "3px"
  },
  "material": {
    "blur": "22px",
    "chromeTint": "60%",
    "saturation": "1.25",
    "surface": "100%",
    "card": "100%",
    "input": "100%",
    "hover": "100%",
    "selected": "100%",
    "modal": "100%",
    "popup": "96%"
  },
  "shadow": {
    "button": "0 1px 1px #1f1f1c0d",
    "navigation": "none",
    "panel": lightPanelShadow,
    "tooltip": lightTooltipShadow,
    "messageInfo": lightTooltipShadow,
    "composer": lightPanelShadow,
    "selected": "inset 0 0 0 1px var(--accent)",
    "source": "inset 0 0 0 1px var(--accent-shadow)",
    "modal": lightPopupShadow,
    "popup": lightPopupShadow,
    "notification": lightPopupShadow
  },
  "opacity": {
    "disabled": ".45",
    "secondary": ".6",
    "completed": ".7"
  },
  "motion": {
    "chatDots": ".9s",
    "navSlide": "260ms cubic-bezier(.32,.04,.22,1)",
    "fast": ".15s"
  },
  "mantineRadius": { "xs": "var(--radius-xs)", "sm": "var(--radius-sm)", "md": "var(--radius-md)", "lg": "var(--radius-lg)", "xl": "var(--radius-xl)" },
  "mantineSpace": { "xs": "0.625rem", "sm": "0.75rem", "md": "1rem", "lg": "1.25rem", "xl": "2rem" },
  "iconSize": {
    "micro": "9px",
    "xs": "12px",
    "sm": "14px",
    "folder": "15px",
    "sidebar": "14px",
    "md": "16px",
    "default": "18px",
    "taskAction": "14px",
    "nav": "20px",
    "empty": "30px"
  },
  // Mantine numeric props originally became rem; keep that scale separate from CSS px geometry.
  "size": {
    "navigationWidth": "52px",
    "navigationExpanded": "184px",
    "newChatRow": "36px",
    "projectRow": "30px",
    "conversationRow": "31px",
    "harnessCatalog": "208px",
    "harnessProperties": "280px",
    "harnessNode": "300px",
    "artifactPreviewHeight": "480px",
    "menubarBrand": "20px",
    "menubarTime": "52px",
    "menubarOpen": "36px",
    "menubarRowPadding": "6px",
    "projectSidebar": "240px",
    "projectSidebarNarrow": "200px",
    "projectSidebarCompact": "176px",
    "projectSidebarMin": "176px",
    "projectSidebarMax": "480px",
    "projectChatMin": "320px",
    "browserMin": "350px",
    "browserTab": "200px",
    "browserHeader": "44px",
    "projectSidebarHandle": "8px",
    "projectSidebarStep": "16px",
    "composerAttachmentImage":"68px",
    "messageReadingWidth":"800px",
    "chatScrollButton":"32px",
    "chatScrollDot":"4px",
    "messageUserWidth":"85%",
    "messageAttachmentImage":"80px",
    "messageAttachmentFile":"224px",
    "messageAction":"28px",
    "messageMediaWidth":"640px",
    "messageMediaHeight":"480px",
    "composerAttachmentFile":"208px",
    "composerAttachmentRadius":"10px",
    "composerSuggestionsMaxHeight":"340px",
    "composerSuggestionsLayer":"300",
    "contextChip": "180px",
    "contextChoices": "360px",
    "componentMaterials": "160px",
    "componentFileList": "360px",
    "componentFilePreview": "280px",
    "action": "2.125rem",
    "taskAction": "24px",
    "actionSmall": "1.5rem",
    "actionAdd": "1.625rem",
    "actionToggle": "1.25rem",
    "button": "34px",
    "input": "38px",
    "compactInput": "32px",
    "completionDate": "10rem",
    "settingsSidebar": "200px",
    "activityTip": "216px",
    "activityHeight": "142px",
    "activityWidth": "100%",
    "settingsControl": "30px",
    "themePreviewWidth": "44px",
    "themePreviewHeight": "28px",
    "weatherSettings": "560px",
    "tab": "32px",
    "settingsModelList": "240px",
    "settingsModelCardMin": "180px",
    "settingsModelCardHeight": "44px",
    "skillDetail": "600px",
    "skillDetailHeight": "720px",
    "pluginListRow": "64px",
    "pluginListIcon": "40px",
    "componentIcon": "32px",
    "pluginListAction": "32px",
    "pluginListMenu": "224px",
    "componentActionMenu": "168px",
    "pluginDetail": "720px",
    "pluginDetailIcon": "60px",
    "pluginDetailHero": "224px",
    "pluginDetailPrompt": "500px",
    "pluginDetailFactLabel": "116px",
    "skillTooltipMaxHeight": "24rem",
    "settingsFactLabel": "72px",
    "inlineInput": "28px",
    "taskBadge": "22px",
    "taskInlineBadge": "20px",
    "navButton": "36px",
    "checkbox": "17px",
    "calendarRefresh": "30px",
    "calendarDay": "26px",
    "calendarDayNarrow": "23px",
    "deadlineStripeWidth": "2px",
    "deadlineStripePeriod": "9px",
    "calendarCountIconCompact": "10px",
    "calendarScheduledGrid": "584px",
    "calendarScheduledGridNarrow": "512px",
    "meetingTime": "132px",
    "dayListRow": "40px",
    "emptyArt": "88px",
    "emptyArtCompact": "64px",
    "weatherArt": "28px",
    "logo": "28px",
    "modal": "28.75rem",
    "modalWide": "45rem",
    "tooltip": "26.25rem",
    "messageInfo": "18rem",
    "projectMenu": "10.625rem",
    "chatMenu": "9.375rem",
    "taskMenu": "15rem",
    "priorityMenu": "6.5rem",
    "taskMenuMaxHeight": "260px",
    "modelMenu": "22rem",
    "modelMenuMaxHeight": "280px"
  }
};
export type Palette = { [K in keyof typeof monoPalette]: string };
export type ThemeTokens = { [Group in keyof typeof themeDefaults]: { [K in keyof typeof themeDefaults[Group]]: string } };
export type ThemeDefinition = {
  name: string;
  description: string;
  colorScheme: 'light' | 'dark';
  palette: Palette;
  tokens?: { [Group in keyof ThemeTokens]?: Partial<ThemeTokens[Group]> };
};

export const themeConfig = {
  defaultTheme: 'mono' as const,
  themes: {
    mono: { name: '浅色', description: '纸墨：暖白纸面，墨色文字', colorScheme: 'light', palette: monoPalette },
    dark: {
      name: '深色', description: '曜石：分层深色，柔和高光', colorScheme: 'dark', palette: darkPalette,
      tokens: {
        shadow: {
          button: '0 1px 1px #00000066', panel: darkPanelShadow, composer: darkPanelShadow,
          tooltip: darkTooltipShadow, messageInfo: darkTooltipShadow,
          modal: darkPopupShadow, popup: darkPopupShadow, notification: darkPopupShadow
        }
      }
    }
  }
} satisfies { defaultTheme: string; themes: Record<string, ThemeDefinition> };
export type ThemeId = keyof typeof themeConfig.themes;
export type AppearanceTheme = ThemeId | 'system';
export const themes = (Object.entries(themeConfig.themes) as [ThemeId, ThemeDefinition][])
  .map(([id, { name, description }]) => ({ id, name, description }));

export function resolveTheme(definition: ThemeDefinition) {
  // Every switch starts from all defaults, so an override cannot leak into the next theme.
  const tokens = Object.fromEntries(Object.entries(themeDefaults).map(([group, defaults]) =>
    [group, { ...defaults, ...definition.tokens?.[group as keyof ThemeTokens] }])) as ThemeTokens;
  return { ...definition, tokens };
}
export type ResolvedTheme = ReturnType<typeof resolveTheme>;
export type InterfaceDensity = 'compact' | 'standard';
export const defaultDensity: InterfaceDensity = 'compact';

// Adjust chrome and row spacing independently of the native window, reading area,
// file previews and resize handles.
function compactLayout(tokens: ThemeTokens) {
  Object.assign(tokens.lineHeight, {projectSelect:'23px', modelSelect:'25px'});
  Object.assign(tokens.fontSize, {
    sm: '11px', md: '12px', content: '13px', lg: '14px',
    xl: '16px', title: '17px', heading: '18px', display: '20px'
  });
  // Use the token number, since standard spacing has already been rounded down.
  for (const key of Object.keys(tokens.space)) {
    if (!/^\d+$/.test(key)) continue;
    const scaled = Math.round(Number(key) * .75);
    tokens.space[key as keyof ThemeTokens['space']] = Math.max(2, scaled - scaled % 2) + 'px';
  }
  Object.assign(tokens.mantineSpace, {xs:'.5rem', sm:'.5rem', md:'.75rem', lg:'.875rem', xl:'1.5rem'});
  Object.assign(tokens.iconSize, {sm:'13px', folder:'14px', md:'15px', default:'16px', nav:'18px', empty:'26px'});
  Object.assign(tokens.radius, {
    compact:'5px', md:'5px', control:'7px', status:'7px', bubble:'9px', card:'9px', panel:'11px', lg:'11px'
  });
  const sizes: Partial<ThemeTokens['size']> = {
    navigationWidth:'44px', navigationExpanded:'164px', navButton:'32px', newChatRow:'30px', projectRow:'26px', conversationRow:'26px',
    projectSidebar:'212px', projectSidebarNarrow:'188px', browserHeader:'36px', browserTab:'174px',
    action:'28px', actionSmall:'22px', actionAdd:'24px', button:'29px', input:'32px', compactInput:'27px',
    inlineInput:'25px', tab:'28px', messageAction:'24px', chatScrollButton:'28px',
    settingsSidebar:'176px', settingsControl:'26px', settingsModelCardMin:'156px', settingsModelCardHeight:'35px',
    settingsModelList:'200px', activityWidth:'635px', activityHeight:'82px', activityTip:'190px',
    pluginListRow:'52px', pluginListIcon:'34px', componentIcon:'28px', pluginListAction:'28px',
    pluginDetailIcon:'50px', pluginDetailHero:'182px', calendarRefresh:'26px', calendarDay:'24px',
    dayListRow:'34px', emptyArt:'72px', emptyArtCompact:'52px'
  };
  Object.assign(tokens.size, sizes);
}

export function getTheme(id: ThemeId, density: InterfaceDensity = 'standard') {
  const resolved = resolveTheme(themeConfig.themes[id]);
  if (density === 'compact') compactLayout(resolved.tokens);
  return resolved;
}

const prefixes: Record<keyof ThemeTokens, string> = {
  fontFamily: 'font', fontSize: 'text', fontWeight: 'weight', lineHeight: 'line', letterSpacing: 'tracking',
  space: 'space', radius: 'radius', border: 'border-width', shadow: 'shadow', opacity: 'opacity',
  motion: 'motion', iconSize: 'icon', size: 'size', mantineRadius: 'component-radius', mantineSpace: 'component-space', material: 'material'
};
export function themeVariables(theme: ResolvedTheme): Record<`--${string}`, string> {
  const variables: Record<`--${string}`, string> = { '--color-scheme': theme.colorScheme, '--accent': 'var(--mint)' };
  for (const [name, value] of Object.entries(theme.palette)) variables[`--${name}`] = value;
  for (const group of Object.keys(prefixes) as (keyof ThemeTokens)[]) {
    for (const [name, value] of Object.entries(theme.tokens[group])) variables[`--${prefixes[group]}-${name}`] = value;
  }
  return variables;
}
