import {ChangeDetectionStrategy, Component} from '@angular/core';
import {MatIconModule} from '@angular/material/icon';
import {
  OFFICIAL_DISCLAIMER,
  SIGNATURE_TECHNICAL_LIMIT,
} from '../../core/rdp-rules';

interface ProtocolControlItem {
  number: string;
  title: string;
  scope: string;
  criteria: string[];
}

@Component({
  selector: 'app-protocol-reference',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  template: `
    <div class="space-y-6">
      <section class="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
        <p class="text-xs text-slate-500">Protocollo di revisione formale</p>
        <h1 class="text-xl font-semibold text-slate-900 tracking-tight">
          I 7 controlli documentali ISO/IEC 17025:2018
        </h1>
        <p class="text-sm text-slate-600 max-w-3xl leading-relaxed">
          Ogni pratica viene esaminata esclusivamente rispetto ai documenti PDF allegati e allo scope Accredia attivo nella sessione. Ogni sezione produce esito CONFORME, ANOMALIA (con segnalazione ANOMALIA GRAVE in caso di sovra-dichiarazione di accreditamento) oppure NON VERIFICABILE.
        </p>
      </section>

      <section class="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
        @for (item of controls; track item.number) {
          <div class="p-6 grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div class="lg:col-span-4 space-y-1">
              <div class="flex items-baseline gap-2.5">
                <span class="text-xs font-mono font-semibold text-slate-400">{{ item.number }}.</span>
                <h2 class="text-base font-semibold text-slate-900">{{ item.title }}</h2>
              </div>
              <p class="text-xs text-slate-500 pl-6">{{ item.scope }}</p>
            </div>
            <ul class="lg:col-span-8 space-y-1.5 text-sm text-slate-700 list-disc pl-5">
              @for (point of item.criteria; track point) {
                <li class="leading-relaxed">{{ point }}</li>
              }
            </ul>
          </div>
        }
      </section>

      <section class="bg-slate-100 border border-slate-200 rounded-xl p-5 space-y-2">
        <div class="flex items-start gap-2.5">
          <mat-icon class="icon-sm text-slate-600 mt-0.5 shrink-0">info_outline</mat-icon>
          <p class="text-xs text-slate-700 leading-relaxed">{{ signatureLimit }}</p>
        </div>
        <div class="flex items-start gap-2.5 pt-2 border-t border-slate-200">
          <mat-icon class="icon-sm text-slate-600 mt-0.5 shrink-0">gavel</mat-icon>
          <p class="text-xs text-slate-700 leading-relaxed">{{ disclaimer }}</p>
        </div>
      </section>
    </div>
  `,
})
export class ProtocolReference {
  readonly disclaimer = OFFICIAL_DISCLAIMER;
  readonly signatureLimit = SIGNATURE_TECHNICAL_LIMIT;

  readonly controls: ProtocolControlItem[] = [
    {
      number: '01',
      title: 'Refusi ed errori di battitura',
      scope: 'Scansione integrale del testo',
      criteria: [
        'Intestazioni, dati anagrafici, identificativi campione e note a piè di pagina.',
        'Nomi dei parametri palesemente errati o incoerenze di formattazione.',
        'Unità di misura non standard o con errori tipografici.',
      ],
    },
    {
      number: '02',
      title: 'Marcatura metodi accreditati',
      scope: 'Esteso a tutti i parametri dell\'RDP (scope Accredia allegato)',
      criteria: [
        'Scansione integrale di tutti i parametri presenti su ogni pagina dell\'RDP (conformi, anomali, non accreditati o subappaltati) senza omissioni.',
        'Confronto rigoroso su combinazione parametro + stessa matrice + metodo di prova (incluse norme combinate con "+" o virgola).',
        'Il simbolo (1) nello scope ("matrice assimilabile") è una condizione regolare e non genera anomalia.',
        'Assente dallo scope (o sospeso con (*)) senza marcatura di non accreditamento nell\'RDP -> ANOMALIA GRAVE (sovra-dichiarazione).',
        'Presente nello scope ma marcato come non accreditato nell\'RDP -> ANOMALIA (sotto-dichiarazione).',
        'Corrispondenze ambigue o norme troncate vengono classificate come NON VERIFICABILE senza forzature.',
      ],
    },
    {
      number: '03',
      title: 'Coerenza date',
      scope: 'Cronologia documentale completa',
      criteria: [
        'Data di ingresso campione <= data/e di inizio analisi per ciascun parametro.',
        'Data di emissione RDP >= data di fine analisi più recente.',
        'Se presente verbale: data/ora di prelievo <= data di ingresso in laboratorio con intervallo di trasporto plausibile.',
      ],
    },
    {
      number: '04',
      title: 'Valori analitici',
      scope: 'Plausibilità formale e convenzioni fuori limite',
      criteria: [
        'Verifica presenza dell\'unità di misura associata e plausibilità numerica (es. esclusione di valori negativi fisicamente impossibili).',
        'Se il PDF esplicita un limite di legge, verifica che i superamenti siano evidenziati secondo la convenzione dichiarata nel documento stesso.',
      ],
    },
    {
      number: '05',
      title: 'Regola LDQ / LOQ e valori "< X"',
      scope: 'Applicata e verificata su tutti i parametri dell\'RDP',
      criteria: [
        'Estrazione integrale di ogni parametro presente nel Rapporto di Prova (incluse le diciture LDQ, LdQ, LOQ, L.Q. e i risultati espressi come "inferiore a" con simbolo, es. "< X", "≤ X", "<= X", "inferiore a X").',
        'Verifica matematica deterministica su ogni parametro dotato di limite esplicitato nel PDF: sia l\'LDQ/LOQ sia l\'eventuale valore "inferiore a" (< X) devono essere almeno 10 volte inferiori al limite di legge (<= Limite / 10).',
        'In caso di violazione, segnala anomalia riportando parametro, valore "< X" / LDQ dichiarato, limite dichiarato, soglia Limite/10 e rapporto percentuale.',
        'Per i parametri privi di limite di legge nel PDF, il parametro resta comunque censito in tabella con esito NON VERIFICABILE (nessun limite viene recuperato da fonti esterne).',
      ],
    },
    {
      number: '06',
      title: 'Presenza piano e verbale di campionamento',
      scope: 'Dipendente dalla responsabilità dichiarata nell\'RDP',
      criteria: [
        'Se il campionamento è dichiarato a cura del laboratorio, entrambi i documenti devono essere presenti nel set di PDF allegati.',
        'Se il campionamento è a cura del cliente, l\'assenza di piano e verbale è pienamente CONFORME.',
      ],
    },
    {
      number: '07',
      title: 'Firma del campionatore nel verbale',
      scope: 'Verifica testuale della sezione firme',
      criteria: [
        'Rileva la presenza del nominativo e di un\'indicazione di firma compilata nel testo estratto dal verbale.',
        'Dichiara obbligatoriamente il limite tecnico: non verifica l\'autenticità grafica o la validità legale di firme manoscritte.',
      ],
    },
  ];
}
