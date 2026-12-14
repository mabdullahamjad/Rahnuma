export type RouteColorInput = { code?: string; name?: string | null; network?: string | null } | null | undefined;
export function routeColor(route: RouteColorInput): string;
export function routeFamily(route: RouteColorInput): 'metrobus' | 'islamabad' | 'rawalpindi-electric' | 'hidden';
export function isPublicRoute(route: (RouteColorInput & { public_catalogue?: boolean; status?: string }) | null | undefined): boolean;
export const routeColors: {
  red: string; orange: string; blue: string; green: string;
  feeder: Readonly<Record<number, string>>;
  feederPalette: readonly string[];
  other: string;
};
