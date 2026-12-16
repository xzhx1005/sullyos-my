import React from 'react';
import { createRoot } from 'react-dom/client';
import { OSProvider } from '../../context/OSContext';
import GroupChat from '../../apps/GroupChat';
createRoot(document.getElementById('root')!).render(<OSProvider><GroupChat/></OSProvider>);
