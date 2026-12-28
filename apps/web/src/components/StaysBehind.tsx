import { Banner } from "@knurl/ui";
import { useLocation } from "wouter";

/** On a device that came into the room of the match with its QR code, when the others of its home went back. */
export function StaysBehind({ onTv = false }: { onTv?: boolean }) {
  const [, navigate] = useLocation();
  return (
    <Banner tone="info" action={{ label: "Type a code", onClick: () => navigate("/join") }}>
      Your other devices went back to your own room.{" "}
      {onTv ? "To go there too, type the code that's on them." : "Scan the QR code on your TV to go there too."}
    </Banner>
  );
}
