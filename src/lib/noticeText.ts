/** Core and plugin diagnostics can include the URL of a failed request. Strip
 * credentials before the text reaches either the banner or its history. */
export function noticeText(text: string): string {
  return text
    .replace(/(\b[a-z][a-z\d+.-]*:\/\/)[^\s/?#<>"']+@/gi, "$1")
    .replace(/([?&](?:access_token|auth_token|api[_-]?key|token|password|signature|x-amz-signature)=)[^\s&#<>"']+/gi, "$1…")
    .replace(/(\bauthorization["']?:[ \t]*["']?(?:basic|bearer)[ \t]+)[^\s,;<>"']+/gi, "$1…");
}
