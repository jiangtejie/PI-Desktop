import { SettingsCard } from "../../settings/primitives";

/**
 * The shared shape of a product surface that has not shipped yet: one
 * centered settings card with a title and one line of explanation.
 *
 * Monitor, Customers, and Data wrap it, and Conversations reuses it for its
 * ready boundary, so every "later phase" surface reads as the same product
 * instead of a mock dashboard. `className` names the page slot; the card
 * itself stays identical everywhere.
 */
export function ProductPlaceholder({
  title,
  body,
  className = "product-placeholder",
}: {
  title: string;
  body: string;
  className?: string;
}) {
  return (
    <div className={className} role="status">
      <SettingsCard title={title}>
        <p>{body}</p>
      </SettingsCard>
    </div>
  );
}
