// M-T4.6 email slice — `kind: mailer` (surface) → infra kind `email`, a
// resource consumed from a workflow through the single `send` verb.  Each
// backend's ResourceAdapter emits a `<resource> send` helper for the bound
// sourceType (smtp / ses / sendgrid); the resource-op call site renders
// through the existing verb-name-generic dispatch on all five backends.
//
// In-memory (`generateSystems`, no compile) — the shape gate.  Compiling
// the emitted vendor clients is each backend's build-gate job (4.6-email-b).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** A one-context system whose workflow calls `mail.send(...)`, parameterised
 *  by target platform and mailer sourceType. */
function src(platform: string, type: "smtp" | "ses" | "sendgrid"): string {
  return `
system Sys {
  subdomain D {
    context Sales with scaffoldHandlers {
      aggregate Order with crudish { customerEmail: string }
      repository Orders for Order { }
      workflow notify {
        create(customerEmail: string) {
          mail.send(customerEmail, "Order received", "Thanks for your order.")
        }
      }
    }
  }
  api A with scaffoldApi(of: D)
  storage pg { type: postgres }
  storage mailServer { type: ${type}, config: { from: "no-reply@acme.test" } }
  resource salesState { for: Sales, kind: state, use: pg }
  resource mail { for: Sales, kind: mailer, use: mailServer }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Sales]
    dataSources: [salesState, mail]
    serves: A
    port: 4000
  }
}
`;
}

const find = (files: Map<string, string>, re: RegExp): string | undefined =>
  [...files].find(([k]) => re.test(k))?.[1];

describe("mailer resource — hono/node", () => {
  it("emits an smtp client module with a mail$send helper + nodemailer dep", async () => {
    const files = await generateSystemFiles(src("node", "smtp"));
    const mod = files.get("d/platform/resources/smtp.ts")!;
    expect(mod).toMatch(/import nodemailer from "nodemailer";/);
    expect(mod).toMatch(/mailFrom = process\.env\.MAIL_FROM \?\? "no-reply@acme.test"/);
    expect(mod).toMatch(
      /export async function mail\$send\(to: string, subject: string, body: string\)/,
    );
    expect(mod).toMatch(/sendMail\(\{ from: mailFrom, to, subject, text: body \}\)/);
    expect(files.get("d/package.json")!).toMatch(/"nodemailer"/);
  });

  it("renders the resource-op call site awaited inline", async () => {
    const files = await generateSystemFiles(src("node", "smtp"));
    const wf = find(files, /workflows\.ts$/)!;
    expect(wf).toMatch(/import \{ mail\$send \} from "\.\.\/platform\/resources\/smtp"/);
    expect(wf).toMatch(
      /await mail\$send\(customerEmail, "Order received", "Thanks for your order."\)/,
    );
  });

  it("ses uses the SES SDK; sendgrid uses @sendgrid/mail", async () => {
    const ses = (await generateSystemFiles(src("node", "ses"))).get("d/platform/resources/ses.ts")!;
    expect(ses).toMatch(/@aws-sdk\/client-ses/);
    expect(ses).toMatch(/new SendEmailCommand/);
    const sg = (await generateSystemFiles(src("node", "sendgrid"))).get(
      "d/platform/resources/sendgrid.ts",
    )!;
    expect(sg).toMatch(/import \{ MailService \} from "@sendgrid\/mail";/);
    expect(sg).toMatch(/mailMail\.send\(\{ to, from: mailFrom, subject, text: body \}\)/);
  });
});

describe("mailer resource — dev compose sidecar", () => {
  it("smtp storage emits a Mailpit sidecar; ses/sendgrid emit none", async () => {
    const smtp = (await generateSystemFiles(src("node", "smtp"))).get("docker-compose.yml")!;
    expect(smtp).toMatch(/image: axllent\/mailpit:latest/);
    expect(smtp).toMatch(/MP_SMTP_AUTH_ACCEPT_ANY: 1/);

    const ses = (await generateSystemFiles(src("node", "ses"))).get("docker-compose.yml")!;
    expect(ses).not.toMatch(/mailpit/);
  });
});
