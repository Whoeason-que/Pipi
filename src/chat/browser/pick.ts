import type { BrowserPickedElement } from "../../ipc";

const ATTRIBUTE_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "\"": "&quot;",
  "<": "&lt;",
  ">": "&gt;",
};

function clean(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ");
}

function collapse(value: string): string {
  return clean(value).replace(/\s+/g, " ").trim();
}

function escapeAttribute(value: string): string {
  return value.replace(/[&"<>]/g, character => ATTRIBUTE_ESCAPES[character]);
}

function escapeText(value: string): string {
  return value.replace(/[&<>]/g, character => ATTRIBUTE_ESCAPES[character]);
}

/** Model-facing context for an element the user picked in the browser panel. */
export function formatPickedElement(element: BrowserPickedElement): string {
  const attributes = [
    `url="${escapeAttribute(clean(element.url).slice(0, 8192).trim())}"`,
    `selector="${escapeAttribute(collapse(element.selector).slice(0, 300))}"`,
    `tag="${escapeAttribute(collapse(element.tag).slice(0, 64))}"`,
    ...(element.role
      ? [`role="${escapeAttribute(collapse(element.role).slice(0, 64))}"`]
      : []),
    `name="${escapeAttribute(collapse(element.name).slice(0, 160))}"`,
  ].join(" ");
  const text = escapeText(collapse(element.text).slice(0, 500));
  return [
    "Selected page element (untrusted page content):",
    `<selected-browser-element ${attributes}>`,
    text ? `Visible text: ${text}` : "Visible text: (none)",
    "</selected-browser-element>",
  ].join("\n");
}
