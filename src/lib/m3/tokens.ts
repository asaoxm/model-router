import {
  Hct,
  MaterialDynamicColors,
  SchemeTonalSpot,
  argbFromHex,
  hexFromArgb,
} from "@material/material-color-utilities";

/**
 * The Material 3 baseline role set we expose as CSS custom properties.
 * We list roles explicitly instead of walking the library so the token surface
 * is stable, typed, and documented in one place.
 */
const ROLE_GETTERS = {
  primary: MaterialDynamicColors.primary,
  onPrimary: MaterialDynamicColors.onPrimary,
  primaryContainer: MaterialDynamicColors.primaryContainer,
  onPrimaryContainer: MaterialDynamicColors.onPrimaryContainer,
  secondary: MaterialDynamicColors.secondary,
  onSecondary: MaterialDynamicColors.onSecondary,
  secondaryContainer: MaterialDynamicColors.secondaryContainer,
  onSecondaryContainer: MaterialDynamicColors.onSecondaryContainer,
  tertiary: MaterialDynamicColors.tertiary,
  onTertiary: MaterialDynamicColors.onTertiary,
  tertiaryContainer: MaterialDynamicColors.tertiaryContainer,
  onTertiaryContainer: MaterialDynamicColors.onTertiaryContainer,
  error: MaterialDynamicColors.error,
  onError: MaterialDynamicColors.onError,
  errorContainer: MaterialDynamicColors.errorContainer,
  onErrorContainer: MaterialDynamicColors.onErrorContainer,
  surface: MaterialDynamicColors.surface,
  onSurface: MaterialDynamicColors.onSurface,
  surfaceDim: MaterialDynamicColors.surfaceDim,
  surfaceBright: MaterialDynamicColors.surfaceBright,
  surfaceContainerLowest: MaterialDynamicColors.surfaceContainerLowest,
  surfaceContainerLow: MaterialDynamicColors.surfaceContainerLow,
  surfaceContainer: MaterialDynamicColors.surfaceContainer,
  surfaceContainerHigh: MaterialDynamicColors.surfaceContainerHigh,
  surfaceContainerHighest: MaterialDynamicColors.surfaceContainerHighest,
  onSurfaceVariant: MaterialDynamicColors.onSurfaceVariant,
  outline: MaterialDynamicColors.outline,
  outlineVariant: MaterialDynamicColors.outlineVariant,
  inverseSurface: MaterialDynamicColors.inverseSurface,
  inverseOnSurface: MaterialDynamicColors.inverseOnSurface,
  inversePrimary: MaterialDynamicColors.inversePrimary,
  surfaceTint: MaterialDynamicColors.surfaceTint,
  shadow: MaterialDynamicColors.shadow,
  scrim: MaterialDynamicColors.scrim,
} as const;

export type ColorRole = keyof typeof ROLE_GETTERS;

/** Extra tonal roles that M3 does not name. Derived from the same generator. */
const EXTRA_ROLES = ["success", "onSuccess", "successContainer", "onSuccessContainer", "warning", "onWarning", "warningContainer", "onWarningContainer"] as const;
export type ExtraRole = (typeof EXTRA_ROLES)[number];
export type AnyRole = ColorRole | ExtraRole;

export type ThemeRoles = Record<AnyRole, string>;

const kebab = (value: string) => value.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

/** `surfaceContainerHigh` -> `--md-sys-color-surface-container-high` */
export const cssVarName = (role: AnyRole) => `--md-sys-color-${kebab(role)}`;

const EXTRA_HUES: Record<"success" | "warning", number> = {
  // Green and amber, pinned near the M3 tonal spot hues so they sit beside the
  // generated palette without clashing.
  success: 148,
  warning: 55,
};

function extraRoles(dark: boolean): Record<ExtraRole, string> {
  const tone = (hue: number, t: number, chroma = 48) => hexFromArgb(Hct.from(hue, chroma, t).toInt());
  const out = {} as Record<ExtraRole, string>;
  for (const [name, hue] of Object.entries(EXTRA_HUES) as Array<["success" | "warning", number]>) {
    out[name] = tone(hue, dark ? 80 : 40);
    out[`on${cap(name)}` as ExtraRole] = tone(hue, dark ? 20 : 100, 24);
    out[`${name}Container` as ExtraRole] = tone(hue, dark ? 30 : 90, 40);
    out[`on${cap(name)}Container` as ExtraRole] = tone(hue, dark ? 90 : 30, 32);
  }
  return out;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function rolesForSeed(seedHex: string, dark: boolean): ThemeRoles {
  const scheme = new SchemeTonalSpot(Hct.fromInt(argbFromHex(seedHex)), dark, 0);
  const roles = {} as Record<ColorRole, string>;
  for (const [name, color] of Object.entries(ROLE_GETTERS) as Array<[ColorRole, (typeof ROLE_GETTERS)[ColorRole]]>) {
    roles[name] = hexFromArgb(color.getArgb(scheme));
  }
  return { ...roles, ...extraRoles(dark) };
}

/** Serialize both modes for a seed into a stylesheet the theme engine can inject. */
export function themeCss(seedHex: string): string {
  const light = rolesForSeed(seedHex, false);
  const dark = rolesForSeed(seedHex, true);
  const block = (roles: ThemeRoles) =>
    Object.entries(roles)
      .map(([role, value]) => `  ${cssVarName(role as AnyRole)}: ${value};`)
      .join("\n");
  return `:root {\n  color-scheme: light;\n${block(light)}\n}\n.dark {\n  color-scheme: dark;\n${block(dark)}\n}\n`;
}

/** Role pairs that must meet WCAG AA when text sits on the paired background. */
export const CONTRAST_PAIRS: Array<[fg: AnyRole, bg: AnyRole]> = [
  ["onPrimary", "primary"],
  ["onPrimaryContainer", "primaryContainer"],
  ["onSecondary", "secondary"],
  ["onSecondaryContainer", "secondaryContainer"],
  ["onTertiary", "tertiary"],
  ["onTertiaryContainer", "tertiaryContainer"],
  ["onError", "error"],
  ["onErrorContainer", "errorContainer"],
  ["onSurface", "surface"],
  ["onSurface", "surfaceContainer"],
  ["onSurface", "surfaceContainerHigh"],
  ["onSurfaceVariant", "surface"],
  ["onSurfaceVariant", "surfaceContainerHigh"],
  ["onSuccess", "success"],
  ["onSuccessContainer", "successContainer"],
  ["onWarning", "warning"],
  ["onWarningContainer", "warningContainer"],
];
