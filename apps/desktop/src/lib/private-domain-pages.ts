export const PRIVATE_DOMAIN_PAGES = [
  "conversations",
  "monitor",
  "customers",
  "data",
] as const;

export type PrivateDomainPage = (typeof PRIVATE_DOMAIN_PAGES)[number];
export const DEFAULT_PRIVATE_DOMAIN_PAGE: PrivateDomainPage = "conversations";

const privateDomainPages = new Set<string>(PRIVATE_DOMAIN_PAGES);

export function isPrivateDomainPage(value: string): value is PrivateDomainPage {
  return privateDomainPages.has(value);
}
