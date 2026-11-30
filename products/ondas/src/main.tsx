import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';
import './sampled.css';
import './guitar.css';
import './bass.css';
import './bass-details.css';
import './composer.css';
import {ProjectTransfer} from './components/ProjectTransfer';
import {DEFAULT_LICENSE_TOLERANCE_MS,licenseValidationExpired} from './licenseHeartbeat';
import {engine} from './audio/engine';
ReactDOM.createRoot(document.getElementById('root')!).render(<><App/><ProjectTransfer/></>);

if(import.meta.env?.PROD){
  const configured=Number(import.meta.env.VITE_ONDAS_LICENSE_TOLERANCE_MS);
  const tolerance=Number.isFinite(configured)&&configured>=30_000?configured:DEFAULT_LICENSE_TOLERANCE_MS;
  let lastPositive=Date.now();
  let blocked=false;
  const overlayId='ondas-license-validation-block';
  const appRoot=document.getElementById('root')!;
  const blockEvent=(event:Event)=>{if(!blocked)return;const overlay=document.getElementById(overlayId);if(event.target instanceof Node&&overlay?.contains(event.target))return;event.preventDefault();event.stopImmediatePropagation()};
  for(const type of ['keydown','keyup','pointerdown','click','touchstart'])window.addEventListener(type,blockEvent,true);
  const removeBlock=()=>{document.getElementById(overlayId)?.remove();appRoot.inert=false;appRoot.removeAttribute('aria-hidden');blocked=false;window.dispatchEvent(new CustomEvent('ondas:license-restored'))};
  const showBlock=()=>{
    if(blocked)return;
    blocked=true;
    engine.panic();
    if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
    appRoot.inert=true;
    appRoot.setAttribute('aria-hidden','true');
    window.dispatchEvent(new CustomEvent('ondas:license-blocked'));
    const overlay=document.createElement('div');
    overlay.id=overlayId;
    overlay.setAttribute('role','alert');
    overlay.style.cssText='position:fixed;inset:0;z-index:2147483647;display:grid;place-content:center;text-align:center;padding:2rem;background:#111827;color:white;font:600 1rem/1.5 system-ui';
    overlay.innerHTML='<div><p>Não foi possível validar a licença do Ondas.</p><p>O projeto permanece guardado no navegador. Restabeleça a ligação para continuar.</p><button type="button" style="padding:.65rem 1rem;border-radius:.5rem;border:0;cursor:pointer">Tentar novamente</button></div>';
    overlay.querySelector('button')?.addEventListener('click',()=>void validateLicense());
    document.body.append(overlay);
  };
  const validateLicense=async()=>{
    try{
      const response=await fetch('/api/protected/ondas/_session',{credentials:'same-origin',cache:'no-store'});
      if(response.status===401||response.status===403){showBlock();window.top?.location.replace('/library?access=revoked');return}
      if(!response.ok)throw new Error(`Licence validation returned ${response.status}`);
      lastPositive=Date.now();
      removeBlock();
    }catch{
      if(licenseValidationExpired(lastPositive,Date.now(),tolerance))showBlock();
    }
  };
  void validateLicense();
  window.setInterval(()=>void validateLicense(),30_000);
}
