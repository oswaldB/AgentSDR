import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildRawEmailMessage } from "./emailTransport.ts";

describe("SMTP message recipients", () => {
  it("retains CC and RFC threading headers but strips BCC from MIME", async () => {
    const raw = await buildRawEmailMessage({
      from: "sender@example.com",
      to: ["to@example.com"],
      cc: ["cc@example.com"],
      bcc: ["hidden@example.com"],
      subject: "Recipient test",
      text: "Body",
      inReplyTo: "<prior@example.com>",
      references: ["<root@example.com>", "<prior@example.com>"],
    });
    const headers = raw.toString().split(/\r?\n\r?\n/, 1)[0];

    assert.match(headers, /^To: to@example\.com$/mi);
    assert.match(headers, /^Cc: cc@example\.com$/mi);
    assert.doesNotMatch(headers, /^Bcc:/mi);
    assert.doesNotMatch(headers, /hidden@example\.com/i);
    assert.match(headers, /^In-Reply-To: <prior@example\.com>$/mi);
    assert.match(headers, /^References: <root@example\.com> <prior@example\.com>$/mi);
  });
});
