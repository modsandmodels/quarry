/** Picture sizes offered in the window. Sides are multiples of 32, which every engine takes as they are. */
export const SIZES: [group: string, sizes: [size: string, ratio: string][]][] = [
  ["Veloci, 1 MP", [["1024x1024", "1:1"], ["1344x768", "16:9"], ["768x1344", "9:16"], ["1152x896", "4:3"], ["896x1152", "3:4"]]],
  ["Alta qualità, 2 MP", [["1536x1536", "1:1"], ["1920x1088", "16:9"], ["1088x1920", "9:16"], ["1664x1248", "4:3"], ["1248x1664", "3:4"]]],
  ["Massima nitidezza, 4 MP", [["2048x2048", "1:1"], ["2560x1440", "16:9"], ["1440x2560", "9:16"]]],
];
