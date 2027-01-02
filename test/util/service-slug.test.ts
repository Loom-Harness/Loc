import { describe, expect, it } from "vitest";
import { identifierSlug, serviceSlug } from "../../src/util/service-slug.js";

describe("the slug of a deployable", () => {
  it.each([
    ["api", "api", "api"],
    ["webApp", "web-app", "web_app"],
    ["web_app", "web-app", "web_app"],
    ["honoApi2", "hono-api2", "hono_api2"],
    ["APIGateway", "apigateway", "apigateway"],
  ])("%s is the folder %s and the identifier %s", (name, folder, identifier) => {
    expect(serviceSlug(name)).toBe(folder);
    expect(identifierSlug(name)).toBe(identifier);
  });
});
