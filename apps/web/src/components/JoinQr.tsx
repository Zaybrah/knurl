import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { joinUrl } from "../api";

export function JoinQr({ code, size = 240 }: { code: string; size?: number }) {
  const url = joinUrl(code);
  const [svg, setSvg] = useState("");
  useEffect(() => {
    QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }).then(setSvg, () => setSvg(""));
  }, [url]);
  return (
    <figure className="qr">
      <div style={{ width: size, height: size, background: "#fff" }} dangerouslySetInnerHTML={{ __html: svg }} />
      <figcaption>
        Scan to join, or open <strong>{location.host}</strong> and enter <strong data-testid="room-code">{code}</strong>
      </figcaption>
    </figure>
  );
}
