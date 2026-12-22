// @vitest-environment happy-dom
import { expect, it } from "vite-plus/test";
import { snapshotSlide } from "./export-card";

it("exports the complete counter value without changing the live slide", () => {
  const stage = document.createElement("div");
  stage.innerHTML =
    '<button>Pause</button><section class="tm-card" data-card="total"><span data-count="157.12B"><span>40.2B</span></span><svg><rect /></svg></section>';
  const slide = stage.querySelector("section")!;
  const snapshot = snapshotSlide(slide, "alice", null);
  expect(snapshot.querySelector("section")?.textContent).toBe("157.12B");
  expect(snapshot.querySelector("button")).toBeNull();
  expect(snapshot.querySelector("rect")).not.toBeNull();
  expect(slide.textContent).toBe("40.2B");
  expect(slide.querySelector("footer")).toBeNull();
});

it("embeds the profile photo and handle on the left and the site name on the right", () => {
  const slide = document.createElement("section");
  slide.innerHTML = '<img src="https://avatars.githubusercontent.com/u/1"/>';
  const avatar = "data:image/png;base64,aW1hZ2U=";
  const snapshot = snapshotSlide(slide, "alice", avatar);
  const footer = snapshot.querySelector("footer")!;
  expect(footer.firstElementChild?.getAttribute("src")).toBe(avatar);
  expect(footer.querySelector("span")?.textContent).toBe("@alice");
  expect(footer.lastElementChild?.textContent).toBe("tokenmaxxing.sh");
  expect(snapshot.querySelector("section img")?.getAttribute("src")).toBe(avatar);
});

it("renders the login as literal text and strips external images on fallback", () => {
  const slide = document.createElement("section");
  slide.innerHTML = '<img src="https://example.com/remote.png"/>';
  const snapshot = snapshotSlide(slide, "<b>login</b>", null);
  expect(snapshot.querySelector("b,img")).toBeNull();
  expect(snapshot.querySelector("footer span")?.textContent).toBe("@<b>login</b>");
});
