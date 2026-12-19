// The Supernote host already provides sn-plugin-lib's Android side at runtime (buildPlugin.sh
// leaves its package out of PluginConfig.json), and this plugin's native code does not use it.
// Skipping it here keeps the native build from pulling its JitPack-only dependencies.
module.exports = {
  dependencies: {
    'sn-plugin-lib': { platforms: { android: null } },
  },
};
