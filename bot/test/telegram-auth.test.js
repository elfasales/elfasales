import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyTelegramUser, MAX_AUTH_AGE_SECONDS } from "../telegram-auth.js";

const token = "synthetic-test-secret";
const now = 1800000000;
const user = { id: 12345, first_name: "Test" };
function signed(fields = {}) {
  const values = { auth_date: String(now), user: JSON.stringify(user), query_id: "test", ...fields };
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret)
    .update(Object.keys(values).sort().map(key => key + "=" + values[key]).join("\n"))
    .digest("hex");
  return new URLSearchParams({ ...values, hash }).toString();
}
const verify = data => verifyTelegramUser(data, token, now);

test("accepts a correctly signed user", () => assert.deepEqual(verify(signed()), user));
test("rejects tampered user", () => {
  const p = new URLSearchParams(signed());
  p.set("user", '{"id":54321}');
  assert.equal(verify(p.toString()), null);
});
test("rejects expired authentication", () =>
  assert.equal(verify(signed({ auth_date: String(now - MAX_AUTH_AGE_SECONDS - 1) })), null));
test("rejects excessive future timestamp", () =>
  assert.equal(verify(signed({ auth_date: String(now + 61) })), null));
test("rejects duplicate fields", () => assert.equal(verify(signed() + "&auth_date=" + now), null));
test("rejects invalid hash or absent data", () => {
  assert.equal(verify("hash=xyz"), null);
  assert.equal(verify(""), null);
});
test("rejects invalid signed user or timestamp", () => {
  assert.equal(verify(signed({ user: '{"id":"12345"}' })), null);
  assert.equal(verify(signed({ auth_date: "invalid" })), null);
});
test("rejects wrong bot secret", () =>
  assert.equal(verifyTelegramUser(signed(), "another-test-secret", now), null));
