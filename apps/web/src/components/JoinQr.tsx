import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { joinUrl } from "../api";

/** The room's QR code, with the join URL as its label. `matchKey`: of a board, so who scans it is there too. */
export function JoinQr({ code, matchKey, className }: { code: string; matchKey?: string; className?: string }) {
  return (
    <QrCode url={joinUrl(code, matchKey)} label={`QR code for ${joinUrl(code)}`} {...(className && { className })} />
  );
}

/** Dark on white with a quiet zone. */
export function QrCode({ url, label, className }: { url: string; label: string; className?: string }) {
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
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
