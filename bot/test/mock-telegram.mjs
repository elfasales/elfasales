// Test-only preload: never contact Telegram or any external network.
import { appendFileSync } from "node:fs";
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  if (url.origin !== "https://api.telegram.org" || !url.pathname.startsWith("/bot12345:synthetic-test-secret/")) throw Error("Unexpected external request in isolated test");
  if (url.pathname.endsWith("/getUpdates")) {
    await new Promise(resolve => setTimeout(resolve, 100));
    return new Response(JSON.stringify({ok:true,result:[]}));
  }
  if (url.pathname.endsWith("/sendMessage")) {
    appendFileSync(process.env.TEST_NOTIFY_FILE,"sent\n");
    return new Response(JSON.stringify({ok:true,result:{message_id:1}}));
  }
  throw Error("Unexpected Telegram method");
};
