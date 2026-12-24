import { PRODUCT_NAME } from "@/lib/agentIdentity";

export function BrandMark({ size = 26, hiddenLabel = true }: { size?: number; hiddenLabel?: boolean }) {
  return (
    <img
      src="/brand/identity/mark.svg"
      width={size}
      height={size}
      alt={hiddenLabel ? "" : PRODUCT_NAME}
      aria-hidden={hiddenLabel || undefined}
      style={{ flexShrink: 0, objectFit: "contain" }}
    />
  );
}
