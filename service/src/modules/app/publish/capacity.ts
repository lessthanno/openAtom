export const capacityMessage = "Publishing capacity is full. You can still preview and export your app. Please try again later.";
export const capacityDenied = (text: string) =>
  /publishing capacity is full|(?:machines?|instances?)[^\n]{0,120}(?:limit|quota|maximum|billing)|(?:limit|quota|maximum|allowed|more than|up to)[^\n]{0,120}machines?/i.test(text);
