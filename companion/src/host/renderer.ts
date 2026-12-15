import '../ui/studio/studio.css'
import '../ui/library/library.css'
import '../ui/discover/discover.css'
import '../ui/setup/setup.css'
import '../ui/chat/chat.css'
import '../ui/stage/stage.css'
import '../ui/characters/characters.css'
import './shell.css'
import '../ui/navigation/navigation.css'
import { mount } from './screen.ts'

const dispose = mount(document.getElementById('app')!, window.companion)
window.addEventListener('pagehide', dispose, { once: true })
