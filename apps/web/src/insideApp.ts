/** The browser inside another app, as far as it says so. What is kept there isn't in the browser that people play in. */
export const isInsideApp = (browser: string): boolean =>
  /WhatsApp|FBAN|FBAV|FB_IAB|Instagram|Snapchat|Telegram|LinkedInApp|Twitter|; wv\)|GSA\//.test(browser);
