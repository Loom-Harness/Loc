import { describe, expect, it } from "vitest";
import { modelTextEntry } from "../../src/util/model-text-key.js";

const sentenceOf = (member: string): string =>
  modelTextEntry({ ctx: "C", type: "A", facet: "rule", member }).defaultText;

describe("a named rule's English default", () => {
  it.each([
    ["currencyMustBeAThreeLetterCode", "Currency must be a three letter code"],
    ["riskScoreMustBeBetween0And100", "Risk score must be between 0 and 100"],
    ["skuMustMatchSKU", "Sku must match SKU"],
    ["bucketMustBeS3Hosted", "Bucket must be S3 hosted"],
    ["nameRequired", "Name required"],
  ])("%s reads as a sentence", (member, expected) => {
    expect(sentenceOf(member)).toBe(expected);
  });
});
