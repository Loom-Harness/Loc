// The spelling of a page's state in its address, run as the real source the
// project ships.  What the address then does is the browser case `list-filter-ui`.
import { describe, expect, it } from "vitest";
import {
  AddressedStates,
  anyText,
  countUpTo,
  type UrlField,
  urlList,
  urlOptional,
  urlOptionalList,
  urlValue,
} from "../../kit/react/src/platform/url-state";

const back = <T>(f: UrlField<T>, value: T): T => {
  const texts = f.write(value);
  return texts.length === 0 ? f.start : (f.read(texts) as T);
};

describe("the spelling of a state in the address", () => {
  it("leaves the start value out and brings every other one back", () => {
    const size = urlValue(countUpTo(500), 10);
    expect([size.write(10), size.write(20)]).toEqual([[], ["20"]]);
    const marks = urlList(anyText, ["a", "b"]);
    expect(marks.write(["a", "b"])).toEqual([]);
    for (const some of [["a"], ["b", "a"], []]) expect(back(marks, some)).toEqual(some);
    const text = urlOptional(anyText, "start");
    expect([back(text, null), back(text, "other"), back(text, "start")]).toEqual([
      null,
      "other",
      "start",
    ]);
    const maybe = urlOptionalList(anyText, null);
    expect(maybe.write(null)).toEqual([]);
    expect(back(maybe, ["a"])).toEqual(["a"]);
  });

  it("tells no value from an empty one where the page starts with none", () => {
    const text = urlOptional(anyText, null);
    expect([back(text, null), back(text, ""), back(text, "a")]).toEqual([null, "", "a"]);
    const marks = urlOptionalList(anyText, null);
    expect([back(marks, null), back(marks, [])]).toEqual([null, []]);
  });

  it("opens a page with the value taken away from a field that starts with one", () => {
    const fields = { text: urlOptional(anyText, "start"), size: urlValue(countUpTo(9), 1) };
    const at = (search: string) =>
      new AddressedStates(fields, { key: "k", pathname: "/", search, state: null }).now;
    expect(at("?text=")).toEqual({ text: null, size: 1 });
    expect(at("?size=0")).toEqual({ text: "start", size: 1 });
  });

  it("takes a wrong text, one too many or one wrong among several as none", () => {
    const page = urlValue(countUpTo(3), 1);
    for (const texts of [["0"], ["4"], ["1.5"], ["x"], [""], ["2", "3"]])
      expect(page.read(texts), texts.join()).toBeUndefined();
    const pages = urlList(countUpTo(3), []);
    expect(pages.read(["1", "9"])).toBeUndefined();
    expect(pages.read(["1", "3"])).toEqual([1, 3]);
  });
});
