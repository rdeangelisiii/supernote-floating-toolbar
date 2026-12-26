/**
 * Floating Toolbar plugin entry. PluginHost runs this when it loads the plugin.
 * @format
 */
import { AppRegistry, Image } from 'react-native';
import App from './App';
import { name as appName } from './app.json';
import { PluginManager } from 'sn-plugin-lib';
import { startToolbar, toggleShown } from './src/controller';
import { startCapture } from './src/capture';
import { startQuickTap } from './src/quicktap';
import { startMagWrite } from './src/magwrite';

AppRegistry.registerComponent(appName, () => App);

PluginManager.init();

const SIDEBAR = 1; // NOTE's sidebar
const BUTTON_TOGGLE = 1;
const SHOW_NO_UI = 0;

async function start() {
  // Sidebar entry: show or hide the floating toolbar.
  await PluginManager.registerButton(SIDEBAR, ['NOTE'], {
    id: BUTTON_TOGGLE,
    name: 'Floating toolbar',
    icon: Image.resolveAssetSource(require('./assets/toolbar.png')).uri,
    showType: SHOW_NO_UI,
  });
  // Settings stay reachable from the plugin's own settings entry, even with the gear button hidden.
  await PluginManager.registerConfigButton();
  PluginManager.registerButtonListener({
    onButtonPress(event) {
      if (Number(event.id) === BUTTON_TOGGLE) toggleShown();
    },
  });
  await startToolbar();
  startCapture(); // Settings > Capture (test bed)
  startQuickTap(); // the Quick Tap custom button
  startMagWrite(); // Settings > MagWrite
}

start().catch(e => console.warn('[toolbar] start failed', e));
