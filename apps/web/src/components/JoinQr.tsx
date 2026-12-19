import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { joinUrl } from "../api";

/** The room's QR code: dark on white with a quiet zone, the join URL as its label. */
export function JoinQr({ code, className }: { code: string; className?: string }) {
  const url = joinUrl(code);
  const [svg, setSvg] = useState("");
  useEffect(() => {
    QRCode.toString(url, {
      type: "svg",
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#ffffff" },
    }).then(setSvg, () => setSvg(""));
  }, [url]);
  return (
    <div
      className={`k-qr${className ? ` ${className}` : ""}`}
      role="img"
      aria-label={`QR code for ${url}`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
