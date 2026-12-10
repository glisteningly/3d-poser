// Shared by the application and development server to keep model paths in sync.
export const builtinModels = {
  low: {
    file: "Rina_V3_low.glb",
    size: "11.3 MB",
    version: "V3",
    eyeHeight: 0.357,
  },
  high: {
    file: "Rina_V3_high.glb",
    size: "137.3 MB",
    version: "V3",
    // Mean iris-center height measured on the normalized high-resolution mesh.
    eyeHeight: 0.356,
  },
} as const;
export const defaultModel = builtinModels.low;
export type BuiltinModel = keyof typeof builtinModels;
