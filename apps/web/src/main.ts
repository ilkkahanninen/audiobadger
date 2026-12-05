import '@fontsource-variable/recursive/casl.css';
import './app.css';
import { mount } from 'svelte';
import Display from './display/Display.svelte';
import Guest from './guest/Guest.svelte';
import Host from './host/Host.svelte';

const target = document.getElementById('app')!;
const path = location.pathname.replace(/\/+$/, '');
const views = { '/host': Host, '/display': Display } as const;
const view = views[path as keyof typeof views] ?? Guest;
document.title = view === Host ? 'Badger Audio — host' : 'Badger Audio';
mount(view, { target });
