import '@fontsource-variable/inter/opsz.css';
import './app.css';
import { mount } from 'svelte';
import Display from './display/Display.svelte';
import Guest from './guest/Guest.svelte';
import Host from './host/Host.svelte';
import { followKeyboard } from './lib/keyboard';

const target = document.getElementById('app')!;
const path = location.pathname.replace(/\/+$/, '');
const views = { '/host': Host, '/display': Display } as const;
const view = views[path as keyof typeof views] ?? Guest;
document.title = view === Host ? 'AudioBadger — host' : 'AudioBadger';
followKeyboard();
mount(view, { target });
