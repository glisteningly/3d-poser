// Shared by the application and development server to keep model paths in sync.
export const builtinModels = {
  low: {
    file: "Rina_V2_low.glb",
    size: "10 MB",
    version: "V2",
    eyeHeight: 0.368,
  },
  high: {
    file: "Rina_V2.glb",
    size: "213.9 MB",
    version: "V2",
    // Mean iris-center height measured on the normalized high-resolution mesh.
    eyeHeight: 0.368,
  },
} as const;
export const defaultModel = builtinModels.low;
export type BuiltinModel = keyof typeof builtinModels;
