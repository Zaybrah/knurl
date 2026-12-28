import { Banner, Button } from "@knurl/ui";
import { useLocation } from "wouter";

/** On a device that came into the room of the match with its QR code, when the others of its home went back. */
export function StaysBehind({ onTv = false }: { onTv?: boolean }) {
  const [, navigate] = useLocation();
  const type = { label: "Type a code", onClick: () => navigate("/join") };
  const text = "Your other devices went back to your own room.";
  // The bar of a TV has one line.
  if (onTv)
    return (
      <Banner tone="info" action={type}>
        {text} To go there too, type the code that&apos;s on them.
      </Banner>
    );
  return (
    <Banner tone="info" className="with-button">
      <span>{text} Scan the QR code on your TV to go there too.</span>
      <Button variant="ghost" block onClick={type.onClick}>
        {type.label}
      </Button>
    </Banner>
  );
}
