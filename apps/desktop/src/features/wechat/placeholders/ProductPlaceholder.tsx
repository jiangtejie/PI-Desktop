import { SettingsCard } from "../../settings/primitives";
import { IconSparkles } from "../../../components/icons";

/**
 * The shared shape of a product surface that has not shipped yet: one centered
 * settings card with a glyph plate, a title, and one line of explanation.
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
      <span className="product-placeholder-glyph" aria-hidden>
        <IconSparkles size={20} />
      </span>
      <SettingsCard title={title}>
        <p>{body}</p>
      </SettingsCard>
    </div>
  );
}
