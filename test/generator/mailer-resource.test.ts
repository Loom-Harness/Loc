// M-T4.6 email slice — `kind: mailer` (surface) → infra kind `email`, a
// resource consumed from a workflow through the single `send` verb.  Each
// backend's ResourceAdapter emits a `<resource> send` helper for the bound
// sourceType (smtp / ses / sendgrid); the resource-op call site renders
// through the existing verb-name-generic dispatch on all five backends.
//
// In-memory (`generateSystems`, no compile) — the shape gate.  Compiling
// the emitted vendor clients is each backend's build-gate job (4.6-email-b).

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** A one-context system whose workflow calls `mail.send(...)`, parameterised
 *  by target platform and mailer sourceType. */
function src(platform: string, type: "smtp" | "ses" | "sendgrid"): string {
  return `
system Sys {
  subdomain D {
    context Sales {
      aggregate Order with crudish { customerEmail: string }
      repository Orders for Order { }
      workflow notify {
        create(customerEmail: string) {
          mail.send(customerEmail, "Order received", "Thanks for your order.")
        }
      }
    }
  }
  api A from D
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

describe("mailer resource — cross-backend emission", () => {
  it("dotnet emits SmtpResources.Mail_Send via MailKit + the call site", async () => {
    const files = await generateSystemFiles(src("dotnet", "smtp"));
    const mod = find(files, /Resources\/SmtpResources\.cs$/)!;
    expect(mod).toMatch(/using MailKit\.Net\.Smtp;/);
    expect(mod).toMatch(
      /public static async Task Mail_Send\(string to, string subject, string body\)/,
    );
    expect(find(files, /NotifyHandler\.cs$/)!).toMatch(/await SmtpResources\.Mail_Send\(/);
  });

  it("dotnet csproj carries MailKit + suppresses its transitive NU1902 advisory", async () => {
    const files = await generateSystemFiles(src("dotnet", "smtp"));
    const csproj = dotnetFile(files, "x.csproj")!;
    expect(csproj).toMatch(/<PackageReference Include="MailKit" Version="[\d.]+" \/>/);
    // The suppress keeps `dotnet build /warnaserror` (NuGet audit → NU1902)
    // green against MailKit/MimeKit's moderate BouncyCastle advisory.
    expect(csproj).toMatch(
      /<NuGetAuditSuppress Include="https:\/\/github\.com\/advisories\/GHSA-9j88-vvj5-vhgr" \/>/,
    );
    expect(csproj).toMatch(
      /<NuGetAuditSuppress Include="https:\/\/github\.com\/advisories\/GHSA-g7hc-96xr-gvvx" \/>/,
    );
  });

  it("dotnet csproj pins the patched System.Security.Cryptography.Pkcs over MailKit's transitive", async () => {
    const files = await generateSystemFiles(src("dotnet", "smtp"));
    const csproj = dotnetFile(files, "x.csproj")!;
    // MailKit → MimeKit resolves Pkcs 8.0.0 (GHSA-2fmv-rv2c-59x7 moderate,
    // GHSA-846f-f764-76mx high → NU1902/NU1903 under /warnaserror); 8.0.2 is
    // the lowest patched release, so it is pinned, never suppressed.
    expect(csproj).toMatch(
      /<PackageReference Include="System\.Security\.Cryptography\.Pkcs" Version="8\.0\.2" \/>/,
    );
    expect(csproj).not.toMatch(/GHSA-2fmv-rv2c-59x7|GHSA-846f-f764-76mx/);
  });

  it("dotnet csproj emits no NuGetAuditSuppress when no mailer is consumed", async () => {
    const files = await generateSystemFiles(
      `
system Sys {
  subdomain D { context Sales {
    aggregate Order with crudish { name: string }
    repository Orders for Order { }
  } }
  api A from D
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg }
  deployable d { platform: dotnet, contexts: [Sales], dataSources: [salesState], serves: A, port: 4000 }
}`,
    );
    const csproj = dotnetFile(files, "x.csproj")!;
    expect(csproj).not.toMatch(/NuGetAuditSuppress/);
    expect(csproj).not.toMatch(/System\.Security\.Cryptography\.Pkcs/);
  });

  it("java emits SmtpResources.mailSend via Jakarta Mail + the call site", async () => {
    const files = await generateSystemFiles(src("java", "smtp"));
    const mod = find(files, /SmtpResources\.java$/)!;
    expect(mod).toMatch(/import jakarta\.mail\.Transport;/);
    expect(mod).toMatch(/public static void mailSend\(String to, String subject, String body\)/);
    expect(find(files, /SalesWorkflows\.java$/)!).toMatch(/SmtpResources\.mailSend\(/);
  });

  it("python emits mail_send via aiosmtplib + the awaited call site", async () => {
    const files = await generateSystemFiles(src("python", "smtp"));
    const mod = find(files, /resources\/smtp\.py$/)!;
    expect(mod).toMatch(/import aiosmtplib/);
    expect(mod).toMatch(/async def mail_send\(to: str, subject: str, body: str\) -> None:/);
    expect(find(files, /workflows_routes\.py$/)!).toMatch(/await mail_send\(customer_email,/);
  });

  it("phoenix emits mail_send via Swoosh + the call site", async () => {
    const files = await generateSystemFiles(src("elixir", "smtp"));
    const mod = find(files, /resources\/smtp\.ex$/)!;
    expect(mod).toMatch(/Swoosh\.Adapters\.SMTP\.deliver/);
    expect(mod).toMatch(/def mail_send\(to, subject, body\)/);
    expect(find(files, /notify\.ex$/)!).toMatch(/D\.Resources\.Smtp\.mail_send\(/);
  });
});

// SMTP credentials ride the connection URL (smtp://user:pass@host) — never the
// `.ddd` source — so every backend must authenticate when userinfo is present.
// nodemailer parses the URL itself; the other four decode + authenticate.
describe("mailer resource — smtp auth from the connection URL", () => {
  it("python passes username/password from the parsed URL", async () => {
    const mod = find(await generateSystemFiles(src("python", "smtp")), /resources\/smtp\.py$/)!;
    expect(mod).toMatch(/username=parsed\.username or None/);
    expect(mod).toMatch(/password=parsed\.password or None/);
    expect(mod).toMatch(/use_tls=parsed\.scheme == "smtps"/);
  });

  it("java installs an Authenticator + starttls/ssl when the URL carries credentials", async () => {
    const mod = find(await generateSystemFiles(src("java", "smtp")), /SmtpResources\.java$/)!;
    expect(mod).toMatch(/uri\.getUserInfo\(\)/);
    expect(mod).toMatch(/mail\.smtp\.auth/);
    expect(mod).toMatch(/new Authenticator\(\)/);
    expect(mod).toMatch(/mail\.smtp\.starttls\.enable/);
  });

  it("dotnet authenticates + picks SecureSocketOptions from the URL", async () => {
    const mod = find(
      await generateSystemFiles(src("dotnet", "smtp")),
      /Resources\/SmtpResources\.cs$/,
    )!;
    expect(mod).toMatch(/uri\.UserInfo/);
    expect(mod).toMatch(/AuthenticateAsync/);
    expect(mod).toMatch(/SecureSocketOptions\.StartTlsWhenAvailable/);
    expect(mod).toMatch(/SecureSocketOptions\.SslOnConnect/);
  });

  it("phoenix passes username/password/auth/tls when the URL carries credentials", async () => {
    const mod = find(await generateSystemFiles(src("elixir", "smtp")), /resources\/smtp\.ex$/)!;
    expect(mod).toMatch(/uri\.userinfo/);
    expect(mod).toMatch(/username: user/);
    expect(mod).toMatch(/auth: :always/);
    expect(mod).toMatch(/tls: if\(uri\.scheme == "smtps"/);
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
