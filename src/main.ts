import './style.css';
import { registerSW } from 'virtual:pwa-register';
import { App } from './app';

new App(document.getElementById('app')!);
registerSW({ immediate: true });
if (navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
