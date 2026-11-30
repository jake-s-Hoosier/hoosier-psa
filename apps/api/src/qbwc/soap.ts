/** The little SOAP 1.1 dialect the QuickBooks Web Connector speaks (Intuit's "QBWC" protocol). */

export interface SoapCall {
  method: string;
  params: Record<string, string>;
}

const unxml = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

export const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Reads the one call in the SOAP body: the element's name and its simple child elements. */
export function parseSoap(xml: string): SoapCall | null {
  const body = /<(?:\w+:)?Body\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Body>/.exec(xml)?.[1];
  if (!body) return null;
  const m = /<(?:\w+:)?(\w+)\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?\1>)/.exec(body);
  if (!m?.[1]) return null;
  const params: Record<string, string> = {};
  // Parameters can carry whole QBXML documents, escaped or inside CDATA.
  const re = /<(?:\w+:)?(\w+)\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?\1>)/g;
  for (const p of (m[2] ?? "").matchAll(re)) {
    const raw = p[2] ?? "";
    const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(raw.trim());
    params[p[1] as string] = cdata ? (cdata[1] as string) : unxml(raw);
  }
  return { method: m[1], params };
}

const NS = "http://developer.intuit.com/";

export function soapResponse(method: string, result: string | number | string[]): string {
  const inner = Array.isArray(result)
    ? `<${method}Result>${result.map((s) => `<string>${esc(s)}</string>`).join("")}</${method}Result>`
    : `<${method}Result>${esc(String(result))}</${method}Result>`;
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"><soap:Body><${method}Response xmlns="${NS}">${inner}</${method}Response></soap:Body></soap:Envelope>`;
}

/** The setup file the Web Connector loads once (File > Add an application). */
export function qwcFile(o: {
  appName: string;
  appUrl: string;
  userName: string;
  ownerId: string;
  fileId: string;
  everyMinutes: number;
  description: string;
}): string {
  return `<?xml version="1.0"?>
<QBWCXML>
  <AppName>${esc(o.appName)}</AppName>
  <AppID></AppID>
  <AppURL>${esc(o.appUrl)}</AppURL>
  <AppDescription>${esc(o.description)}</AppDescription>
  <AppSupport>${esc(o.appUrl)}</AppSupport>
  <UserName>${esc(o.userName)}</UserName>
  <OwnerID>{${o.ownerId}}</OwnerID>
  <FileID>{${o.fileId}}</FileID>
  <QBType>QBFS</QBType>
  <Scheduler>
    <RunEveryNMinutes>${o.everyMinutes}</RunEveryNMinutes>
  </Scheduler>
  <IsReadOnly>false</IsReadOnly>
</QBWCXML>
`;
}
