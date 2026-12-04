import { siInstagram, siWechat, siWhatsapp, type SimpleIcon } from "simple-icons";

/**
 * The official app logos (Simple Icons, CC0 icon data) for the social media
 * list: a white mark on the brand's own colour; Instagram on its gradient.
 */

const ICONS: Record<string, SimpleIcon> = {
  instagram: siInstagram,
  whatsapp_business: siWhatsapp,
  wechat: siWechat,
};

export default function BrandLogo({ provider, size = 36 }: { provider: string; size?: number }) {
  const icon = ICONS[provider];
  if (!icon) return null;
  const isInstagram = provider === "instagram";
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-xl ${
        isInstagram ? "bg-gradient-to-br from-[#feda75] via-[#d62976] to-[#4f5bd5]" : ""
      }`}
      style={{ width: size, height: size, background: isInstagram ? undefined : `#${icon.hex}` }}
      role="img"
      aria-label={icon.title}
    >
      <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="#ffffff" aria-hidden="true">
        <path d={icon.path} />
      </svg>
    </span>
  );
}
