/* wochenbericht.js – Wochenabfrage Baustelle für den Innendienst.
   Am Ende jeder Arbeitswoche hält der Vorarbeiter den Baufortschritt fest: fester
   Fragenkatalog in acht Abschnitten (ab v85.8 mit Hebebühnen), Pflichtfotos und Pflicht-Begründungen an
   festgelegten Stellen, dazu ein optionales Notizfeld je Auswahlpunkt. Daraus entsteht
   ein gestalteter Word-Bericht (Logo, Ampel-Übersicht, farbige Abschnitts-Balken, Fotos
   zwei pro Zeile), der über App.shareFile verschickt wird.

   Der Bericht bleibt jederzeit bearbeitbar (kein „Abschließen"). Den Word-Bericht gibt es
   erst, wenn alles vollständig ist – offene Punkte werden dann rot markiert. Je
   Kalenderwoche und Auftrag gibt es genau einen Bericht. Wie die Baubehinderungsanzeigen
   bleiben die Berichte beim Team (keine Übergabe); ihre Fotos stecken aber im ZIP-Export.

   Daten liegen am Job-Objekt (kein DB-Schema-Bump):
     job.wochenberichte = [ { id, kw:'2026-W41', gespraechspartner, katalog, vor,
                              antworten: { <pid>: { status, text, notiz, nichts,
                                                    unter: { status, text },
                                                    bereiche: { <uid>: { status, text, bestaetigt } },
                                                    anzahl } },
                              erstelltAm, updatedAt, exportiertAm } ]
   katalog: 2 ab v82 (Baufortschritt nach Bereichen), 3 ab v85.8 (+ Spannungsversorgung, Hebebühnen);
   fehlt das Feld, ist es ein
   älterer Bericht mit dem alten Fragenkatalog (ABSCHNITTE_V1), der unverändert so bleibt.
   Ein neuer Bericht übernimmt den Fortschritt (Punkte vom Typ 'fortschritt') aus dem letzten
   Bericht mit katalog 2; vor = { <pid>: status } hält den übernommenen Gewerksstatus fest.
   Fotos liegen im photos-Store unter '__wochenbericht__<id>__<pid>' (Fortschrittsbilder:
   '<pid>' = 'd2-<gruppe>'), Feld kind:'wochenbericht', caption. Das führende '__' hält
   sie aus Bilddoku, Zählern und Sicherungs-Erinnerung heraus (DB.isBilddokuPhoto).
*/
const Wochenbericht = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const NS = '__wochenbericht__';
  const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const escAttr = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ------------------------------------------------------------ Fragenkatalog
  // Typen:  'wahl'  Auswahlknöpfe (+ optional Pflichttext, Pflichtfotos, Unterfrage)
  //         'frei'  Freitext oder Knopf „– nichts –" (nichts: Beschriftung des Knopfs)
  //         'fotos' Fotogruppen; mit pflichtMin Pflicht (Summe über alle Gruppen, Ausnahme
  //                 per Knopf „nichts"), ohne pflichtMin freiwillig und nicht mitgezählt
  //  frei + fotosPflicht: Fotos werden Pflicht, sobald Text eingetragen ist
  // Ampel je Option (Word-Übersicht): gruen | gelb | rot | grau; kurz = Kurzform für den Ordnerkopf
  const JA_NEIN = (jaAmpel, neinAmpel) => [
    { v: 'ja', label: 'Ja', ampel: jaAmpel }, { v: 'nein', label: 'Nein', ampel: neinAmpel }];
  const KABELZUG = [
    { v: 'ja', label: 'Ja', ampel: 'gruen' },
    { v: 'teilweise', label: 'teilweise', ampel: 'gelb',
      text: { pflicht: true, label: 'Was ist noch offen? (Pflichtfeld)' } },
    { v: 'nein', label: 'Nein', ampel: 'rot' },
  ];

  // Alter Fragenkatalog (bis v81) – bleibt für die damals angelegten Berichte erhalten.
  const ABSCHNITTE_V1 = [
    { id: 's1', titel: 'Behinderungen', punkte: [
      { id: 'b1', typ: 'wahl', titel: 'Bestehende Behinderungen', optionen: [
        { v: 'ja', label: 'Ja', ampel: 'rot',
          fotos: { min: 1, label: 'Foto der Behinderung (Pflicht, mindestens 1)' },
          unter: { titel: 'An Innendienst übermittelt', optionen: [
            { v: 'ja', label: 'Ja', ampel: 'gruen' },
            { v: 'nein', label: 'Nein', ampel: 'rot',
              text: { pflicht: true, label: 'Begründung – warum nicht übermittelt? (Pflichtfeld)' } },
          ] } },
        { v: 'nein', label: 'Nein', ampel: 'gruen' },
      ] },
    ] },
    { id: 's2', titel: 'Baufortschritt allgemein', punkte: [
      { id: 'a1', typ: 'frei', titel: 'Diese Woche abgeschlossen', nichts: '– nichts –', ausBautagebuch: true },
      { id: 'a2', typ: 'frei', titel: 'Noch offen', nichts: '– nichts –' },
      { id: 'a3', typ: 'wahl', titel: 'Fertigstellungstermin gefährdet', optionen: [
        { v: 'ja', label: 'Ja', ampel: 'rot', text: { pflicht: true, label: 'Begründung (Pflichtfeld)' } },
        { v: 'nein', label: 'Nein', ampel: 'gruen' },
      ] },
    ] },
    { id: 's3', titel: 'Fortschritt nach Bereichen', punkte: [
      { id: 'f1', typ: 'wahl', titel: 'Kabelzug Datenkabel beendet', optionen: KABELZUG },
      { id: 'f2', typ: 'wahl', titel: 'Kabelzug Instore-Communication beendet', optionen: KABELZUG },
      { id: 'f3', typ: 'frei', titel: 'Ausbau Datendosen, abgeschlossene Bereiche', nichts: '– noch keine –' },
      { id: 'f4', typ: 'wahl', titel: 'Messung Datenports', optionen: [
        { v: 'keine', label: 'keine', ampel: 'grau' },
        { v: 'teilweise', label: 'teilweise', ampel: 'gelb' },
        { v: 'komplett', label: 'komplett', ampel: 'gruen' },
      ] },
      { id: 'f5', typ: 'wahl', titel: 'NWS eingebracht', viele: true, optionen: [
        { v: 'nichtangeliefert', label: 'noch nicht angeliefert', ampel: 'grau' },
        { v: 'angeliefert', label: 'angeliefert, nicht eingebracht', kurz: 'angeliefert', ampel: 'gelb',
          fotos: { min: 1, label: 'Foto der Netzwerkschränke (Pflicht, mindestens 1)' } },
        { v: 'filiale', label: 'in der Filiale', kurz: 'in Filiale', ampel: 'gelb',
          fotos: { min: 1, label: 'Foto der Netzwerkschränke (Pflicht, mindestens 1)' } },
        { v: 'serverraum', label: 'im Serverraum aufgestellt', kurz: 'im Serverraum', ampel: 'gruen',
          fotos: { min: 1, label: 'Foto der Netzwerkschränke (Pflicht, mindestens 1)' } },
      ] },
      // Sobald etwas eingetragen ist (also nicht „noch nicht begonnen"), sind 3 Fotos Pflicht.
      { id: 'f6', typ: 'frei', titel: 'Aufbau Serverschränke (Fortschritt)', nichts: '– noch nicht begonnen –',
        fotosPflicht: { min: 3, label: 'Fotos der Serverschränke (Pflicht, mindestens 3)' } },
      { id: 'f7', typ: 'frei', titel: 'Inbetriebnahme (Fortschritt)', nichts: '– noch nicht begonnen –' },
      { id: 'f8', typ: 'wahl', titel: 'Aufbau Büro abgeschlossen', optionen: JA_NEIN('gruen', 'gelb') },
      { id: 'f9', typ: 'wahl', titel: 'Aufbau LiLi abgeschlossen', optionen: JA_NEIN('gruen', 'gelb') },
      { id: 'f10', typ: 'wahl', titel: 'Digitales Backschema aufgebaut', optionen: JA_NEIN('gruen', 'gelb') },
      { id: 'f11', typ: 'wahl', titel: 'Headset installiert', optionen: JA_NEIN('gruen', 'gelb') },
    ] },
    { id: 's4', titel: 'Dokumentation', punkte: [
      { id: 'd1', typ: 'wahl', titel: 'Bilddokumentation', optionen: [
        { v: 'keine', label: 'keine', ampel: 'rot' },
        { v: 'teilweise', label: 'teilweise', ampel: 'gelb' },
        { v: 'komplett', label: 'komplett', ampel: 'gruen' },
      ] },
      // Ab v60 Pflicht: mindestens 3 Fotos, außer „kein Fortschritt diese Woche". Die Gruppe
      // behält die id 'kabel' (früher „Kabelzüge"), damit vorhandene Fotos weiter zählen; die
      // frühere Gruppe „Serverschränke" (d2-server) zieht nach f6 um (siehe altFotosUmziehen).
      { id: 'd2', typ: 'fotos', titel: 'Fortschrittsbilder', pflichtMin: 3, wordSpalten: 3,
        nichts: '– kein Fortschritt diese Woche –', gruppen: [
          { id: 'kabel', label: 'Kabelzug/Ausbau Datendosen' },
        ] },
      { id: 'd3', typ: 'wahl', titel: 'VoCoVo-Ausleuchtung übermittelt (nur zu Beginn der Baustelle)', optionen: [
        { v: 'ja', label: 'Ja', ampel: 'gruen' },
        { v: 'nein', label: 'Nein', ampel: 'gelb' },
        { v: 'erledigt', label: 'bereits erledigt', ampel: 'gruen' },
      ] },
    ] },
    { id: 's5', titel: 'Rückfragen & Vorkommnisse', punkte: [
      { id: 'r1', typ: 'frei', titel: 'Offene Rückfragen an Innendienst / FlexPos', nichts: '– keine –' },
      { id: 'r2', typ: 'frei', titel: 'Besondere Vorkommnisse (Schäden, Mängel, Konflikte in der Filiale)',
        nichts: '– keine –', fotosFrei: 'Fotos (freiwillig)' },
      { id: 'r3', typ: 'frei', titel: 'Sonstiges', nichts: '– nichts –' },
    ] },
    { id: 's6', titel: 'Material', punkte: [
      { id: 'm1', typ: 'wahl', titel: 'SDP-Anlieferung vollständig', optionen: [
        { v: 'ja', label: 'Ja', ampel: 'gruen' },
        { v: 'nein', label: 'Nein', ampel: 'rot',
          text: { pflicht: true, label: 'Was fehlt? (Pflichtfeld)' },
          unter: { titel: 'An FlexPos gemeldet', optionen: [
            { v: 'ja', label: 'Ja', ampel: 'gelb' }, { v: 'nein', label: 'Nein', ampel: 'rot' },
          ] } },
        // Ohne Lieferung gibt es nichts zu prüfen – keine weiteren Angaben nötig.
        { v: 'nichtangeliefert', label: 'wurde noch nicht angeliefert', ampel: 'grau' },
      ] },
      { id: 'm2', typ: 'wahl', titel: 'Material in Filiale hinterlassen', optionen: [
        { v: 'ja', label: 'Ja', ampel: 'gelb',
          text: { pflicht: true, label: 'Lagerort (Pflichtfeld)' },
          fotos: { min: 1, label: 'Foto des Lagerorts (Pflicht, mindestens 1)' } },
        { v: 'nein', label: 'Nein', ampel: 'gruen' },
      ] },
      { id: 'm3', typ: 'frei', titel: 'Fehlendes / benötigtes Material (bis zur Fertigstellung)', nichts: '– nichts –' },
    ] },
    { id: 's7', titel: 'Tickets', punkte: [
      { id: 't1', typ: 'wahl', titel: 'Alle zugewiesenen Tickets an- und abgemeldet', optionen: [
        { v: 'ja', label: 'Ja', ampel: 'gruen' },
        { v: 'nein', label: 'Nein', ampel: 'rot', text: { pflicht: true, label: 'Begründung (Pflichtfeld)' } },
      ] },
    ] },
  ];
  // Ab v82 (katalog 2): Kabelzug, Datendosen, Netzwerkschränke und Inbetriebnahme als
  // Gewerke vom Typ 'fortschritt'. Je Gewerk „noch nicht begonnen / teilweise / fertig“;
  // nur bei „teilweise“ werden die Unterpunkte einzeln beantwortet, ein teilweise fertiger
  // Unterpunkt braucht einen Text (was offen ist und warum). Der Stand („3 von 6 fertig“)
  // steht oben in der App und im Word-Bericht. Die Netzwerkschränke behalten die id 'f6',
  // damit ihre Fotos (auch die umgezogenen „Serverschränke“) weiter dazugehören.
  const GEWERK_OPT = [
    { v: 'nicht', label: 'noch nicht begonnen', ampel: 'grau' },
    { v: 'teilweise', label: 'teilweise', ampel: 'gelb' },
    { v: 'fertig', label: 'fertig', ampel: 'gruen' },
  ];
  const BEREICH_OPT = [
    { v: 'nicht', label: 'nicht begonnen', ampel: 'grau' },
    { v: 'teilweise', label: 'teilweise', ampel: 'gelb' },
    { v: 'fertig', label: 'fertig', ampel: 'gruen' },
    { v: 'entfaellt', label: 'entfällt', ampel: 'grau' },
  ];
  const BEREICHE = [
    ['verkauf', 'Verkaufsbereich'], ['kasse', 'Kassenzone'], ['akten', 'Aktenraum'], ['pfand', 'Pfandraum'],
    ['lager', 'Filiallager'], ['technik', 'Technikebene'], ['back', 'Backbereich'], ['sozial', 'Sozialbereich'],
  ].map(([id, label]) => ({ id, label }));
  const SCHRAENKE = [1, 2, 3].flatMap((n) => [
    { id: `s${n}-key`, label: 'Keystone-Module', schrank: n },
    { id: `s${n}-tp`, label: 'Transferpanels', schrank: n },
  ]);
  const V1_S3 = ABSCHNITTE_V1.find((s) => s.id === 's3').punkte;
  const v1Punkt = (id) => V1_S3.find((p) => p.id === id);
  // „Noch offen“ (a2) entfällt ab katalog 2 – die offenen Punkte stehen jetzt bei den Gewerken.
  const ABSCHNITTE = ABSCHNITTE_V1.map((s) => (s.id === 's2' ? { ...s, punkte: s.punkte.filter((p) => p.id !== 'a2') }
    : s.id !== 's3' ? s : { ...s, punkte: [
    { id: 'g1', typ: 'fortschritt', titel: 'Kabelzug', unter: BEREICHE, entfaellt: true },
    // Kabelzug Instore-Communication (v82.3): ohne Bereiche, bei „teilweise“ Pflichttext;
    // steht mit im Kasten „Baufortschritt“ (imKasten).
    { id: 'g3', typ: 'wahl', titel: 'Kabelzug IC', imKasten: true, optionen: GEWERK_OPT.map((o) => (o.v !== 'teilweise' ? o
      : { ...o, text: { pflicht: true, label: 'Fehlende Bereiche und/oder Begründung (Pflichtfeld)' } })) },
    // Installation Lautsprecher Instore-Communication (v83.1): bei „teilweise“ Pflichttext,
    // bei „teilweise“ und „fertig“ jede Woche mindestens 1 Übersichtsbild Verkauf.
    { id: 'g5', typ: 'wahl', titel: 'Installation Lautsprecher (IC)', imKasten: true, optionen: GEWERK_OPT.map((o) => {
      const fotos = { min: 1, label: 'Übersichtsbild Verkauf (Pflicht, mindestens 1)' };
      if (o.v === 'teilweise') return { ...o, text: { pflicht: true, label: 'Fehlende Bereiche und/oder Begründung (Pflichtfeld)' }, fotos };
      return o.v === 'fertig' ? { ...o, fotos } : o;
    }) },
    // Ab v83.3 stehen alle Punkte von Abschnitt 3 im Kasten „Baufortschritt“; NWS mit Stufenbalken.
    { ...v1Punkt('f5'), imKasten: true, stufen: true },
    { id: 'g2', typ: 'fortschritt', titel: 'Ausbau Datendosen', unter: BEREICHE, entfaellt: true },
    // Pflichtfotos, solange die Schränke in Arbeit sind – und in der Woche, in der sie fertig
    // werden. War „fertig“ schon in der Vorwoche, entfällt die Pflicht (fotoPflicht).
    { id: 'f6', typ: 'fortschritt', titel: 'Aufbau Netzwerkschränke', unter: SCHRAENKE, schraenke: true,
      fotos: { min: 3, label: 'Fotos der Netzwerkschränke (Pflicht, mindestens 3)' } },
    { id: 'g4', typ: 'fortschritt', titel: 'Inbetriebnahme', unter: [
      { id: 'ibn40', label: 'IBN 4.0-Komponenten' },
      { id: 'ibnrest', label: 'IBN restliche Komponenten' },
    ] },
    // Messung Datenports: ab katalog 2 bei „teilweise“ mit Pflichttext (v82.3).
    { ...v1Punkt('f4'), imKasten: true, optionen: v1Punkt('f4').optionen.map((o) => (o.v !== 'teilweise' ? o
      : { ...o, text: { pflicht: true, label: 'Fehlende Datenports und/oder Begründung (Pflichtfeld)' } })) },
    // Büro, LiLi, Backschema, Headset (v83.3): wie Kabelzug IC statt Ja/Nein; alte Antworten
    // stellt jaNeinUmstellen() um (ja -> fertig, nein -> nicht). Die ids bleiben (AVL-Tool).
    ...[['f8', 'Aufbau Büro'], ['f9', 'Aufbau LiLi'], ['f10', 'Digitales Backschema'], ['f11', 'Headset']]
      .map(([id, titel]) => ({ id, typ: 'wahl', titel, imKasten: true, optionen: GEWERK_OPT.map((o) => (o.v !== 'teilweise' ? o
        : { ...o, text: { pflicht: true, label: 'Was fehlt noch und/oder Begründung (Pflichtfeld)' } })) })),
  ] }));

  // ---- Ab v85.8 (katalog 3): Spannungsversorgung (Abschnitt 3) und Abschnitt „Hebebühnen“.
  // Neue Punkte tragen ab: 3 – in Berichten mit katalog 2 fehlen sie, damit fertige oder schon
  // verschickte Berichte nicht plötzlich offene Pflichtpunkte haben.
  // Typ 'zeilen': mehrere Zeilen mit denselben Knöpfen in einer Karte (a.bereiche[<zeile>]).
  // Typ 'buehnen': Anzahl Hebebühnen vor Ort (a.status '0'|'1'|'2') + je Bühne Pflichtfoto
  //   (Fotogruppen '<pid>-b1', '<pid>-b2'). Nummer und Standort belegt das Foto (Michael).
  // sichtbar(bericht): Punkt nur zeigen/verlangen, wenn die Bedingung erfüllt ist.
  // vorbelegen(alterStatus): Status für den neuen Bericht aus der Vorwoche (oder null).
  const statusVon = (b, pid) => ((b && b.antworten && b.antworten[pid]) || {}).status;
  const SPANNUNG = { id: 'f12', typ: 'zeilen', titel: 'Spannungsversorgung', imKasten: true, ab: 3,
    zeilen: [{ id: 'nws', label: 'NWS' }, { id: 'filiale', label: 'Filiale' }],
    optionen: [
      { v: 'ja', label: 'vorhanden', ampel: 'gruen' },
      { v: 'nein', label: 'nicht vorhanden', ampel: 'rot',
        text: { pflicht: true, label: 'Seit wann / an wen gemeldet? (Pflichtfeld)' } },
    ] };
  const BUEHNEN_DA = ['ok', 'probleme', 'erledigt'];
  const buehnenDa = (b) => BUEHNEN_DA.includes(statusVon(b, 'h1'));
  const HEBEBUEHNEN = { id: 's8', titel: 'Hebebühnen', ab: 3, punkte: [
    { id: 'h1', typ: 'wahl', titel: 'Einbringen in die Filiale', viele: true, optionen: [
      { v: 'keine', label: 'keine Hebebühne benötigt', kurz: 'keine benötigt', ampel: 'grau' },
      { v: 'nichtangeliefert', label: 'noch nicht angeliefert', kurz: 'nicht angeliefert', ampel: 'grau' },
      { v: 'ok', label: 'ohne Probleme eingebracht', kurz: 'eingebracht', ampel: 'gruen' },
      { v: 'probleme', label: 'Probleme beim Einbringen', kurz: 'Probleme', ampel: 'rot',
        text: { pflicht: true, label: 'Was ist das Problem? (Pflichtfeld)' },
        fotos: { min: 1, label: 'Foto des Problems (Pflicht, mindestens 1)' } },
      { v: 'erledigt', label: 'bereits erledigt', ampel: 'gruen' },
    ], vorbelegen: (alt) => (alt === 'ok' || alt === 'erledigt' ? 'erledigt' : alt === 'keine' ? 'keine' : null) },
    { id: 'h2', typ: 'buehnen', titel: 'Hebebühnen vor Ort', sichtbar: buehnenDa,
      gruppen: [{ id: 'b1', label: 'Hebebühne 1' }, { id: 'b2', label: 'Hebebühne 2' }] },
    { id: 'h3', typ: 'wahl', titel: 'Wird die 2. Hebebühne noch gebraucht?',
      sichtbar: (b) => buehnenDa(b) && statusVon(b, 'h2') === '2', optionen: JA_NEIN('gruen', 'gelb') },
  ] };
  ABSCHNITTE.find((s) => s.id === 's3').punkte.splice(
    ABSCHNITTE.find((s) => s.id === 's3').punkte.findIndex((p) => p.id === 'f6') + 1, 0, SPANNUNG);
  ABSCHNITTE.splice(ABSCHNITTE.findIndex((s) => s.id === 's5') + 1, 0, HEBEBUEHNEN);
  const ABSCHNITTE_K2 = ABSCHNITTE.filter((s) => !s.ab).map((s) => ({ ...s, punkte: s.punkte.filter((p) => !p.ab) }));

  // Katalog des geöffneten Berichts; ausgeblendete Punkte (sichtbar) fehlen. Sie stehen
  // jeweils am Ende ihres Abschnitts, die Nummern der übrigen bleiben also gleich.
  const katalogVon = (b) => (b && b.katalog >= 3 ? ABSCHNITTE : b && b.katalog === 2 ? ABSCHNITTE_K2 : ABSCHNITTE_V1);
  const abschnitte = () => katalogVon(current).map((s) => (s.punkte.some((p) => p.sichtbar)
    ? { ...s, punkte: s.punkte.filter((p) => !p.sichtbar || p.sichtbar(current)) } : s));
  const allePunkte = () => abschnitte().flatMap((s) => s.punkte);
  const istPflicht = (p) => p.typ !== 'fotos' || !!p.pflichtMin;
  const pflichtPunkte = () => allePunkte().filter(istPflicht);
  const D2_GRUPPEN = new Set([...ABSCHNITTE_V1, ...ABSCHNITTE].flatMap((s) => s.punkte)
    .filter((p) => p.gruppen).flatMap((p) => p.gruppen.map((g) => p.id + '-' + g.id)));

  // --------------------------------------------------------- Kalenderwochen
  // ISO 8601: Woche mit dem ersten Donnerstag des Jahres ist KW 1, Wochen beginnen montags.
  function isoWoche(d) {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const tag = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - tag);
    const jahr = t.getUTCFullYear();
    const woche = Math.ceil(((t - Date.UTC(jahr, 0, 1)) / 86400000 + 1) / 7);
    return { jahr, woche };
  }
  const kwKey = (o) => o.jahr + '-W' + String(o.woche).padStart(2, '0');
  function kwParse(key) {
    const m = String(key || '').match(/^(\d{4})-W(\d{2})$/);
    return m ? { jahr: +m[1], woche: +m[2] } : null;
  }
  // Montag der ISO-Woche als lokales Datum.
  function montag(o) {
    const jan4 = new Date(o.jahr, 0, 4);
    const tag = jan4.getDay() || 7;
    const m = new Date(o.jahr, 0, 4 - tag + 1);
    m.setDate(m.getDate() + (o.woche - 1) * 7);
    return m;
  }
  const plusTage = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const kurz = (d) => String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.';
  function kwText(key) {
    const o = kwParse(key);
    return o ? `KW ${o.woche}/${o.jahr}` : String(key || '');
  }
  function zeitraumText(key) {
    const o = kwParse(key);
    if (!o) return '';
    const mo = montag(o);
    return kurz(mo) + '–' + kurz(plusTage(mo, 4)) + o.jahr;
  }

  // KW-Auswahl: von der KW des Auftragsdatums bis heute, dazu alle KWs mit Bericht.
  function kwListe(job) {
    const heute = kwKey(isoWoche(new Date()));
    const set = new Set([heute]);
    const datum = job && job.header && job.header.datum;
    const m = String(datum || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      let d = new Date(+m[1], +m[2] - 1, +m[3]);
      for (let i = 0; i < 60 && d <= new Date(); i++, d = plusTage(d, 7)) set.add(kwKey(isoWoche(d)));
    }
    for (const b of liste(job)) set.add(b.kw);
    return Array.from(set).sort().reverse();
  }

  // ------------------------------------------------------------------ Zustand
  let current = null;         // geöffneter Bericht (evtl. noch nicht im Job gespeichert)
  let fotoZahl = new Map();   // pid -> Anzahl Fotos im geöffneten Bericht
  let offen = new Set();      // aufgeklappte Abschnitte
  let activeUrls = [];
  let cameraInput = null, galleryInput = null, fotoZiel = null;
  let saveTimer = null;
  // Nach einem Export-Versuch mit offenen Punkten bleiben diese rot markiert, bis sie
  // erledigt sind – auch über spätere Neuaufbauten der Liste hinweg.
  let pruefModus = false;

  const liste = (job) => (job && job.wochenberichte) || [];
  const nodeKeyFor = (id, pid) => NS + id + '__' + pid;
  const neueId = () => 'wb' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  function leer(kw) {
    return { id: neueId(), kw, gespraechspartner: '', katalog: 3, vor: {}, antworten: {},
      erstelltAm: Date.now(), updatedAt: Date.now(), exportiertAm: null };
  }
  // Fortschritt aus dem letzten älteren Bericht (katalog 2) übernehmen. Teilweise fertige
  // Unterpunkte muss der Techniker bestätigen („unverändert“) oder ändern; alles andere gilt
  // gleich als beantwortet. Fotos werden nicht übernommen.
  // nurNeue (v85.9): beim Umstellen eines offenen Berichts auf katalog 3 nur die neuen Punkte
  // (ab: 3) vorbelegen, die noch keine Antwort haben – alles andere bleibt, wie es ist.
  function vorbelegen(job, b, nurNeue) {
    const vorher = liste(job).filter((x) => x.katalog >= 2 && x.kw < b.kw)
      .sort((x, y) => (x.kw < y.kw ? 1 : -1))[0];
    if (!vorher) return;
    const leereAntwort = (status) => ({ status, text: '', notiz: '', nichts: false, unter: { status: null, text: '' } });
    const neuePunkte = HEBEBUEHNEN.punkte.concat([SPANNUNG]);
    for (const p of nurNeue ? neuePunkte : ABSCHNITTE.flatMap((s) => s.punkte)) {
      if (nurNeue && b.antworten[p.id]) continue;
      const alt = vorher.antworten[p.id];
      // v85.8: „bereits erledigt“ / „keine benötigt“ (Hebebühnen), Spannung „vorhanden“, Anzahl Bühnen.
      if (p.vorbelegen && alt && alt.status) {
        const s = p.vorbelegen(alt.status);
        if (s) { b.antworten[p.id] = leereAntwort(s); b.vor[p.id] = alt.status; }
      }
      if (p.typ === 'zeilen' && alt && alt.bereiche) {
        const bereiche = {};
        for (const u of p.zeilen) if ((alt.bereiche[u.id] || {}).status === 'ja') bereiche[u.id] = { status: 'ja', text: '' };
        if (Object.keys(bereiche).length) b.antworten[p.id] = Object.assign(leereAntwort(null), { bereiche });
      }
      if (p.typ === 'buehnen' && alt && alt.status != null && (!p.sichtbar || p.sichtbar(vorher))) {
        b.antworten[p.id] = leereAntwort(alt.status);
        b.vor[p.id] = alt.status;             // Zahl der Felder bei „alle abgeholt“ (Kasten)
      }
      if (p.typ !== 'fortschritt') continue;
      if (!alt || !alt.status) continue;
      const neu = { status: alt.status, text: '', notiz: '', nichts: false, unter: { status: null, text: '' }, bereiche: {} };
      if (alt.anzahl) neu.anzahl = alt.anzahl;
      for (const [uid, x] of Object.entries(alt.bereiche || {})) {
        neu.bereiche[uid] = { status: x.status, text: x.text || '', bestaetigt: x.status !== 'teilweise' };
      }
      b.antworten[p.id] = neu;
      b.vor[p.id] = alt.status;
    }
  }
  function antwort(pid) {
    const a = current.antworten;
    if (!a[pid]) a[pid] = { status: null, text: '', notiz: '', nichts: false, unter: { status: null, text: '' } };
    if (!a[pid].unter) a[pid].unter = { status: null, text: '' };
    return a[pid];
  }
  // Ein neuer Bericht kommt erst mit der ersten Eingabe in den Auftrag – sonst stünde
  // nach jedem Durchblättern der KWs ein leerer Bericht im Archiv.
  function ablegen() {
    const job = App.getCurrentJob();
    if (!job || !current) return;
    if (!job.wochenberichte) job.wochenberichte = [];
    if (!job.wochenberichte.includes(current)) job.wochenberichte.push(current);
    current.updatedAt = Date.now();
  }
  function scheduleSave() {
    ablegen();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { App.saveCurrentJob(); }, 500);
  }
  async function saveNow() {
    ablegen();
    clearTimeout(saveTimer);
    await App.saveCurrentJob();
  }
  // Beim Verlassen der Ansicht, Auftragswechsel und Wegwischen der App (wie Vorpruefung.flush).
  async function flush() {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    try { await App.saveCurrentJob(); } catch (e) { console.warn('Wochenbericht sichern fehlgeschlagen', e); }
  }

  // ----------------------------------------------------------- Vollständigkeit
  const voll = (s) => !!String(s || '').trim();

  // Unterpunkte, die bei „teilweise“ zu beantworten sind (bei den Netzwerkschränken nur die
  // der gewählten Anzahl Schränke).
  const sichtbareUnter = (p, a) => (p.schraenke ? p.unter.filter((u) => u.schrank <= (+a.anzahl || 0)) : p.unter);
  const bereichVon = (a, uid) => (a.bereiche || {})[uid] || {};
  // Stand eines Gewerks: „3 von 6 fertig · 1 teilweise“; entfallende Bereiche zählen nicht.
  // anteilFertig/anteilTeil für den Balken (0…1).
  // NWS eingebracht: Stufen des Balkens (v83.3) – erreicht ab der jeweiligen Option.
  const NWS_STUFEN = [['angeliefert', 'angeliefert'], ['in Filiale', 'filiale'], ['im Serverraum', 'serverraum']];
  // Zeile „Hebebühnen“ im Kasten „Baufortschritt“ (v85.10, Variante B): ein Eintrag für den ganzen
  // Abschnitt 6, Balken mit einem Feld je Bühne. Ohne „Vorwoche … abgezogen“ – ein Team, das die
  // Baustelle übernommen hat, kann den Stand der Vorwoche nicht kennen (Michael).
  const KASTEN_BUEHNEN = { id: 's8', typ: 'abschnittszeile', titel: 'Hebebühnen' };
  function buehnenStand(b) {
    const leerSt = (text, ampel, felder) => ({ text, ampel, anteilFertig: 0, anteilTeil: 0, felder });
    const grau = (label) => [{ label, farbe: 'o' }];
    const h1 = statusVon(b, 'h1'), h2 = statusVon(b, 'h2'), h3 = statusVon(b, 'h3');
    if (h1 === 'keine') return leerSt('keine Hebebühne benötigt', 'grau', grau('entfällt'));
    if (h1 === 'nichtangeliefert') return leerSt('noch nicht angeliefert', 'grau', grau('noch nicht angeliefert'));
    if (!BUEHNEN_DA.includes(h1) || !['0', '1', '2'].includes(h2)) return leerSt('noch nicht ausgefüllt', 'rot', grau('offen'));
    const n = +h2;
    if (n === 0) {
      const vor = Math.max(1, +(((b && b.vor) || {}).h2) || 0);
      return leerSt('alle abgeholt', 'grau', Array.from({ length: vor }, () => ({ label: 'abgeholt', farbe: 'o' })));
    }
    const felder = Array.from({ length: n }, (_, i) => ({ label: 'Bühne ' + (i + 1), farbe: 'f' }));
    if (h1 === 'probleme') {
      felder.forEach((x) => { x.farbe = 'r'; });
      return leerSt(`Probleme beim Einbringen · ${n} vor Ort`, 'rot', felder);
    }
    if (n === 2 && h3 === 'nein') {
      felder[1].farbe = 't';
      return leerSt('2 vor Ort · 2. Bühne nicht mehr benötigt', 'gelb', felder);
    }
    return leerSt(`${n} vor Ort`, 'gruen', felder);
  }
  // Kasten-Liste: Punkte mit imKasten, am Ende die Zeile „Hebebühnen“ (nur wenn der Abschnitt da ist).
  const kastenPunkte = () => allePunkte().filter(imKasten)
    .concat(abschnitte().some((s) => s.id === 's8') ? [KASTEN_BUEHNEN] : []);

  function fortschrittStand(p, a) {
    a = a || {};
    // Spannungsversorgung (v85.8): grün nur, wenn alle Zeilen „vorhanden“ sind.
    if (p.typ === 'zeilen') {
      const z = p.zeilen.map((u) => [u, p.optionen.find((o) => o.v === bereichVon(a, u.id).status)]);
      const felder = z.map(([u, o]) => ({ label: u.label, farbe: !o ? 'o' : o.ampel === 'gruen' ? 'f' : 'r' }));
      if (z.some(([, o]) => !o)) return { text: 'noch nicht ausgefüllt', ampel: 'rot', anteilFertig: 0, anteilTeil: 0, felder };
      const ja = z.filter(([, o]) => o.ampel === 'gruen').length;
      const text = ja === z.length ? p.zeilen.map((u) => u.label).join(' und ') + ' vorhanden'
        : z.map(([u, o]) => `${u.label} ${o.label}`).join(' · ');
      return { text, ampel: ja === z.length ? 'gruen' : 'rot', anteilFertig: ja / z.length, anteilTeil: 0, felder };
    }
    if (p.typ === 'abschnittszeile') return buehnenStand(current);
    // Auswahlpunkt (Kabelzug IC, Messung, NWS, Büro …): Stand aus der gewählten Option;
    // grün füllt den Balken grün, gelb gelb, grau bleibt leer.
    if (p.typ === 'wahl') {
      const o = p.optionen.find((x) => x.v === a.status);
      if (!o) return { text: 'noch nicht ausgefüllt', ampel: 'rot', anteilFertig: 0, anteilTeil: 0 };
      const st = { text: o.label, ampel: o.ampel, anteilFertig: o.ampel === 'gruen' ? 1 : 0, anteilTeil: o.ampel === 'gelb' ? 1 : 0 };
      if (p.stufen) {
        const idx = p.optionen.findIndex((x) => x.v === a.status);   // 0 = noch nicht angeliefert
        st.stufen = NWS_STUFEN.map(([label], i) => ({ label, an: i < idx }));
        st.farbe = o.ampel === 'gruen' ? 'f' : 't';
      }
      return st;
    }
    if (a.status === 'fertig') return { text: 'fertig', ampel: 'gruen', anteilFertig: 1, anteilTeil: 0 };
    if (a.status === 'nicht') return { text: 'noch nicht begonnen', ampel: 'grau', anteilFertig: 0, anteilTeil: 0 };
    if (a.status !== 'teilweise') return { text: 'noch nicht ausgefüllt', ampel: 'rot', anteilFertig: 0, anteilTeil: 0 };
    // Punkt ohne Unterpunkte (Kabelzug IC): „teilweise“ füllt den Balken gelb.
    if (!p.unter) return { text: 'teilweise', ampel: 'gelb', anteilFertig: 0, anteilTeil: 1 };
    const zaehlen = sichtbareUnter(p, a).filter((u) => bereichVon(a, u.id).status !== 'entfaellt');
    const fertig = zaehlen.filter((u) => bereichVon(a, u.id).status === 'fertig').length;
    const teil = zaehlen.filter((u) => bereichVon(a, u.id).status === 'teilweise').length;
    const gesamt = zaehlen.length;
    if (!gesamt) return { text: 'teilweise', ampel: 'gelb', anteilFertig: 0, anteilTeil: 0 };
    return {
      text: `${fertig} von ${gesamt} fertig` + (teil ? ` · ${teil} teilweise` : ''),
      ampel: 'gelb', anteilFertig: fertig / gesamt, anteilTeil: teil / gesamt, fertig, gesamt,
    };
  }
  // Punkte im Kasten „Baufortschritt“ oben (App und Word): die Gewerke plus imKasten-Punkte.
  const imKasten = (p) => p.typ === 'fortschritt' || !!p.imKasten;
  // NWS-Pflichtfotos: solange in Arbeit, und in der Woche, in der „fertig“ neu dazukommt.
  function fotoPflicht(p, a) {
    if (!p.fotos) return false;
    if (a.status === 'teilweise') return true;
    return a.status === 'fertig' && ((current && current.vor) || {})[p.id] !== 'fertig';
  }

  function punktFertig(p) {
    const a = (current && current.antworten[p.id]) || {};
    if (p.typ === 'fortschritt') {
      if (!GEWERK_OPT.some((o) => o.v === a.status)) return false;
      if (a.status === 'teilweise') {
        if (p.schraenke && !a.anzahl) return false;
        for (const u of sichtbareUnter(p, a)) {
          const x = bereichVon(a, u.id);
          if (!x.status) return false;
          if (x.status === 'teilweise' && (!voll(x.text) || x.bestaetigt === false)) return false;
        }
      }
      return !fotoPflicht(p, a) || (fotoZahl.get(p.id) || 0) >= p.fotos.min;
    }
    if (p.typ === 'fotos') {
      if (!p.pflichtMin) return true;
      return !!a.nichts || (fotoZahl.get(p.id) || 0) >= p.pflichtMin;
    }
    if (p.typ === 'zeilen') {
      return p.zeilen.every((u) => {
        const x = bereichVon(a, u.id);
        const o = p.optionen.find((q) => q.v === x.status);
        return !!o && !(o.text && o.text.pflicht && !voll(x.text));
      });
    }
    if (p.typ === 'buehnen') {
      if (!['0', '1', '2'].includes(a.status)) return false;
      return p.gruppen.slice(0, +a.status).every((g) => (fotoZahl.get(p.id + '-' + g.id) || 0) >= 1);
    }
    if (p.typ === 'frei') {
      if (a.nichts) return true;
      if (!voll(a.text)) return false;
      return !p.fotosPflicht || (fotoZahl.get(p.id) || 0) >= p.fotosPflicht.min;
    }
    const opt = p.optionen.find((o) => o.v === a.status);
    if (!opt) return false;
    if (opt.text && opt.text.pflicht && !voll(a.text)) return false;
    if (opt.fotos && (fotoZahl.get(p.id) || 0) < opt.fotos.min) return false;
    if (opt.unter) {
      const u = a.unter || {};
      const uo = opt.unter.optionen.find((o) => o.v === u.status);
      if (!uo) return false;
      if (uo.text && uo.text.pflicht && !voll(u.text)) return false;
    }
    return true;
  }
  const kopfFertig = () => voll(current && current.gespraechspartner);
  function stand() {
    const pf = pflichtPunkte();
    const fertig = pf.filter(punktFertig).length + (kopfFertig() ? 1 : 0);
    return { fertig, gesamt: pf.length + 1 };
  }
  const abschnittStand = (s) => {
    const pf = s.punkte.filter(istPflicht);
    return { fertig: pf.filter(punktFertig).length, gesamt: pf.length };
  };

  // ------------------------------------------------------------------ Fotos
  function setupInputs() {
    if (cameraInput) return;
    cameraInput = document.createElement('input');
    cameraInput.type = 'file'; cameraInput.accept = 'image/*';
    cameraInput.capture = 'environment'; cameraInput.hidden = true;
    galleryInput = document.createElement('input');
    galleryInput.type = 'file'; galleryInput.accept = 'image/*';
    galleryInput.multiple = true; galleryInput.hidden = true;
    cameraInput.addEventListener('change', onPhotosSelected);
    galleryInput.addEventListener('change', onPhotosSelected);
    document.body.appendChild(cameraInput);
    document.body.appendChild(galleryInput);
  }

  async function onPhotosSelected(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length || !fotoZiel || !current) return;
    const job = App.getCurrentJob();
    await saveNow();                       // Bericht existiert jetzt sicher im Auftrag
    const nodeKey = nodeKeyFor(current.id, fotoZiel);
    const deviceId = await DB.getDeviceId();
    for (const file of files) {
      try {
        const blob = await Photos.compress(file);
        const n = await DB.countPhotos(job.id, nodeKey);
        await DB.addPhoto({
          jobId: job.id, nodeKey, seq: n + 1, blob, createdAt: Date.now(), caption: '', kind: 'wochenbericht',
          srcId: deviceId + ':' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        });
      } catch (err) {
        console.error(err);
        App.toast('Foto konnte nicht hinzugefügt werden: ' + App.fehlerText(err), 5000);
      }
    }
    await zaehleFotos();
    await render(`.wb-item[data-pid="${fotoZiel.split('-')[0]}"]`);
  }

  async function fotosVon(pid) {
    const job = App.getCurrentJob();
    if (!job || !current) return [];
    return DB.getPhotos(job.id, nodeKeyFor(current.id, pid));
  }
  async function zaehleFotos() {
    fotoZahl = new Map();
    const job = App.getCurrentJob();
    if (!job || !current) return;
    const praefix = NS + current.id + '__';
    for (const p of await DB.getAllPhotos(job.id)) {
      if (typeof p.nodeKey !== 'string' || p.nodeKey.indexOf(praefix) !== 0) continue;
      const teil = p.nodeKey.slice(praefix.length);
      const pid = teil.split('-')[0];
      // Fotos aus nicht mehr angebotenen Fortschritts-Gruppen (NWS, Inbetriebnahme bis
      // v50) zählen nicht mehr mit – sie bleiben gespeichert und stecken weiter im ZIP.
      if (teil.includes('-') && !D2_GRUPPEN.has(teil)) continue;
      fotoZahl.set(pid, (fotoZahl.get(pid) || 0) + 1);
      if (teil.includes('-')) fotoZahl.set(teil, (fotoZahl.get(teil) || 0) + 1);   // je Gruppe (Hebebühnen)
    }
  }

  // Alle Fotos eines Punkts löschen (auch die seiner Fotogruppen „<pid>-<gruppe>").
  async function fotosVerwerfen(pid) {
    const job = App.getCurrentJob();
    if (!job || !current) return;
    const key = nodeKeyFor(current.id, pid);
    for (const ph of await DB.getAllPhotos(job.id)) {
      if (ph.nodeKey === key || String(ph.nodeKey).indexOf(key + '-') === 0) await DB.deletePhotoById(ph.id);
    }
    await zaehleFotos();
  }

  // Bis v59 gab es bei den Fortschrittsbildern eine Gruppe „Serverschränke" (d2-server).
  // Ab v60 gehören diese Fotos zu „Aufbau Serverschränke" (f6) und zählen dort zu den
  // Pflichtbildern. Einmal je Auftrag und Sitzung, für alle Wochenberichte des Auftrags.
  const umgezogen = new Set();
  async function altFotosUmziehen(job) {
    if (!job || umgezogen.has(job.id)) return;
    umgezogen.add(job.id);
    const alt = (await DB.getAllPhotos(job.id)).filter((ph) => typeof ph.nodeKey === 'string'
      && ph.nodeKey.indexOf(NS) === 0 && ph.nodeKey.endsWith('__d2-server'));
    const naechste = new Map();
    for (const ph of alt.sort((x, y) => (x.seq || 0) - (y.seq || 0))) {
      const ziel = ph.nodeKey.slice(0, -'d2-server'.length) + 'f6';
      if (!naechste.has(ziel)) naechste.set(ziel, (await DB.countPhotos(job.id, ziel)) + 1);
      ph.nodeKey = ziel;
      ph.seq = naechste.get(ziel);
      naechste.set(ziel, ph.seq + 1);
      await DB.updatePhoto(ph);
    }
  }

  async function fotoBlock(cont, pid, label, pflichtMin) {
    const box = document.createElement('div');
    box.className = 'wb-fotos';
    const anzahl = (await fotosVon(pid)).length;
    const fehlt = pflichtMin && anzahl < pflichtMin;
    box.innerHTML = `<div class="wb-fotolabel${fehlt ? ' fehlt' : ''}">${escHtml(label)}</div>
      <div class="vp-photos"></div>
      <div class="toolrow vp-photobtns">
        <button type="button" class="btn ghost wb-cam">${Icon('camera')} Foto</button>
        <button type="button" class="btn ghost wb-gal">${Icon('image')} Galerie</button>
      </div>`;
    box.querySelector('.wb-cam').onclick = () => { fotoZiel = pid; cameraInput.click(); };
    box.querySelector('.wb-gal').onclick = () => { fotoZiel = pid; galleryInput.click(); };
    cont.appendChild(box);
    const thumbs = box.querySelector('.vp-photos');
    for (const ph of await fotosVon(pid)) {
      const url = URL.createObjectURL(ph.blob);
      activeUrls.push(url);
      const w = document.createElement('div');
      w.className = 'vp-thumb';
      w.innerHTML = `<img src="${url}" alt="" loading="lazy" />
        <input class="vp-cap" type="text" placeholder="Bildunterschrift" value="${escAttr(ph.caption || '')}" autocomplete="off" />
        <button type="button" class="vp-del" title="Foto entfernen" aria-label="Foto entfernen">${Icon('x')}</button>`;
      w.querySelector('.vp-cap').onchange = async (ev) => { ph.caption = ev.target.value; await DB.updatePhoto(ph); };
      w.querySelector('.vp-del').onclick = async () => {
        const ok = await App.openConfirm('Foto entfernen?', '<p>Dieses Foto wirklich aus dem Wochenbericht entfernen?</p>', 'Entfernen', true);
        if (!ok) return;
        await DB.deletePhotoById(ph.id);
        await zaehleFotos();
        await render(`.wb-item[data-pid="${pid.split('-')[0]}"]`);
      };
      thumbs.appendChild(w);
    }
  }

  // --------------------------------------------------------------- Rendering
  function auswahlKnoepfe(optionen, aktiv, viele) {
    const art = (o) => (o.ampel === 'gruen' ? 'ok' : o.ampel === 'rot' ? 'warn' : o.ampel === 'gelb' ? 'mid' : 'neutral');
    return `<div class="vp-seg wb-seg${viele ? ' viele' : ''}" role="group">` + optionen.map((o) =>
      `<button type="button" class="vp-opt${aktiv === o.v ? ' active ' + art(o) : ''}" data-val="${escAttr(o.v)}">${escHtml(o.label)}</button>`
    ).join('') + '</div>';
  }

  // Textfeld so hoch wie sein Inhalt (mindestens die CSS-Mindesthöhe). Ohne Zieh-Griff:
  // der ließ sich beim Scrollen versehentlich greifen und das Feld auf eine Zeile stauchen.
  function autoHoehe(ta) {
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 2 + 'px';
  }

  // Balken für den Stand eines Gewerks (App): grün = fertig, gelb = teilweise.
  // felder (v85.10): beschriftete Felder je Zeile/Bühne – f grün, t gelb, r rot, o grau.
  const balkenHtml = (st) => (st.felder
    ? `<div class="wb-fs-bar stufen">${st.felder.map((x) => `<i class="${x.farbe === 'o' ? '' : x.farbe}">${escHtml(x.label)}</i>`).join('')}</div>`
    : st.stufen
    ? `<div class="wb-fs-bar stufen">${st.stufen.map((x) => `<i class="${x.an ? st.farbe : ''}">${escHtml(x.label)}</i>`).join('')}</div>`
    : `<div class="wb-fs-bar"><i class="f" style="width:${(st.anteilFertig * 100).toFixed(1)}%"></i>`
    + `<i class="t" style="width:${(st.anteilTeil * 100).toFixed(1)}%"></i></div>`);

  // Gewerk (Typ 'fortschritt'): Status, bei „teilweise“ je Unterpunkt eine Zeile.
  async function fortschrittKarte(card, p, a) {
    const neu = () => render(`.wb-item[data-pid="${p.id}"]`);
    if (!a.bereiche) a.bereiche = {};
    card.insertAdjacentHTML('beforeend', auswahlKnoepfe(GEWERK_OPT, a.status));
    card.lastElementChild.querySelectorAll('.vp-opt').forEach((b) => {
      b.onclick = async () => { a.status = b.dataset.val; await saveNow(); await neu(); };
    });
    const st = fortschrittStand(p, a);
    if (a.status) card.insertAdjacentHTML('beforeend', `<div class="wb-fs-mini"><span>${escHtml(st.text)}</span>${balkenHtml(st)}</div>`);

    if (a.status === 'teilweise') {
      const box = document.createElement('div');
      box.className = 'wb-bereiche';
      if (p.schraenke) {
        box.insertAdjacentHTML('beforeend', `<div class="wb-uq">Anzahl Netzwerkschränke</div>`
          + auswahlKnoepfe([{ v: '2', label: '2 Schränke', ampel: 'neutral' }, { v: '3', label: '3 Schränke', ampel: 'neutral' }],
            a.anzahl ? String(a.anzahl) : null));
        box.lastElementChild.querySelectorAll('.vp-opt').forEach((b) => {
          b.onclick = async () => { a.anzahl = +b.dataset.val; await saveNow(); await neu(); };
        });
      }
      const opts = p.entfaellt ? BEREICH_OPT : BEREICH_OPT.filter((o) => o.v !== 'entfaellt');
      let schrank = 0;
      for (const u of sichtbareUnter(p, a)) {
        if (p.schraenke && u.schrank !== schrank) {
          schrank = u.schrank;
          box.insertAdjacentHTML('beforeend', `<div class="wb-schrank">Schrank ${schrank}</div>`);
        }
        if (!a.bereiche[u.id]) a.bereiche[u.id] = { status: null, text: '', bestaetigt: true };
        const x = a.bereiche[u.id];
        const pruefen = x.status === 'teilweise' && x.bestaetigt === false;
        const row = document.createElement('div');
        row.className = 'wb-bereich' + (x.status ? ' gesetzt' : '') + (pruefen ? ' pruefen' : '');
        row.innerHTML = `<div class="wb-bname">${escHtml(u.label)}</div>` + auswahlKnoepfe(opts, x.status);
        row.querySelectorAll('.vp-opt').forEach((b) => {
          b.onclick = async () => { x.status = b.dataset.val; x.bestaetigt = true; await saveNow(); await neu(); };
        });
        if (x.status === 'teilweise') {
          row.insertAdjacentHTML('beforeend', `<label class="vp-textlabel wb-detail">Was ist offen, und warum nicht fertig? (Pflichtfeld)
            <textarea class="vp-text wb-auto wb-btext" rows="2">${escHtml(x.text || '')}</textarea></label>`
            + (pruefen ? `<div class="wb-pruefen"><span>aus der Vorwoche übernommen – bitte prüfen</span>
                <button type="button" class="btn ghost wb-unveraendert">${Icon('check')} unverändert</button></div>` : ''));
          const ta = row.querySelector('.wb-btext');
          ta.oninput = () => {
            x.text = ta.value; x.bestaetigt = true;
            autoHoehe(ta);
            row.classList.remove('pruefen');
            const hinweis = row.querySelector('.wb-pruefen');
            if (hinweis) hinweis.remove();
            scheduleSave(); aktualisiere();
          };
          const ok = row.querySelector('.wb-unveraendert');
          if (ok) ok.onclick = async () => { x.bestaetigt = true; await saveNow(); await neu(); };
        }
        box.appendChild(row);
      }
      card.appendChild(box);
    }
    // Fotos: Pflicht nach fotoPflicht; schon vorhandene Fotos bleiben sichtbar.
    if (p.fotos) {
      const pflicht = fotoPflicht(p, a);
      if (pflicht || (fotoZahl.get(p.id) || 0)) {
        await fotoBlock(card, p.id, pflicht ? p.fotos.label : 'Fotos der Netzwerkschränke (freiwillig)', pflicht ? p.fotos.min : 0);
      }
    }
  }

  // Kasten „Baufortschritt“ oben: Stand aller Gewerke; Antippen öffnet das Gewerk.
  function renderFortschritt() {
    const box = $('#wbFortschritt');
    if (!box) return;
    const gewerke = current && current.katalog >= 2 ? kastenPunkte() : [];
    box.hidden = !gewerke.length;
    if (!gewerke.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="wb-fs-titel">Baufortschritt</div>' + gewerke.map((p) => {
      const st = fortschrittStand(p, current.antworten[p.id]);
      return `<button type="button" class="wb-fs-row ${st.ampel}" data-pid="${p.id}">
          <span class="wb-fs-name">${escHtml(p.titel)}</span>
          <span class="wb-fs-text">${escHtml(st.text)}</span>${balkenHtml(st)}</button>`;
    }).join('');
    box.querySelectorAll('.wb-fs-row').forEach((b) => {
      b.onclick = async () => {
        const pid = b.dataset.pid;
        if (klappt) return;
        // Zeile „Hebebühnen“: den ganzen Abschnitt öffnen (keine Unterordner).
        if (pid === KASTEN_BUEHNEN.id) {
          if (offen.has(pid)) { App.kopfNachOben(document.querySelector(secSel(pid))); return; }
          offen = new Set([pid]);
          offenSub = new Set();
          aufgeklappt = secSel(pid);
          await render();
          return;
        }
        const s = abschnitte().find((x) => x.punkte.some((q) => q.id === pid));
        if (!s) return;
        // Abschnitt und Unterordner des Punkts öffnen; der Unterordner gleitet nach oben.
        if (offen.has(s.id) && offenSub.has(pid)) { App.kopfNachOben(document.querySelector(subSel(pid))); return; }
        if (offen.has(s.id)) { await klappen('.wb-sub', subSel(pid), () => { offenSub = new Set([pid]); return true; }); return; }
        offen = new Set([s.id]);
        offenSub = new Set([pid]);
        aufgeklappt = subSel(pid);
        await render();
      };
    });
  }

  async function karte(p) {
    const a = antwort(p.id);
    const card = document.createElement('div');
    card.className = 'wb-item' + (istPflicht(p) ? '' : ' neutral');
    card.dataset.pid = p.id;
    card.innerHTML = `<div class="wb-q"><span class="wb-check">${Icon('circle-check')}</span>${escHtml(p.titel)}</div>`;

    if (p.typ === 'wahl') {
      const opt = p.optionen.find((o) => o.v === a.status);
      card.insertAdjacentHTML('beforeend', auswahlKnoepfe(p.optionen, a.status, p.viele));
      card.querySelectorAll('.wb-seg > .vp-opt').forEach((b) => {
        b.onclick = async () => { a.status = b.dataset.val; await saveNow(); await render(`.wb-item[data-pid="${p.id}"]`); };
      });
      if (opt && opt.text) {
        card.insertAdjacentHTML('beforeend', `<label class="vp-textlabel wb-detail">${escHtml(opt.text.label)}
          <textarea class="vp-text wb-auto wb-text" rows="3">${escHtml(a.text || '')}</textarea></label>`);
        card.querySelector('.wb-text').oninput = (ev) => { a.text = ev.target.value; autoHoehe(ev.target); scheduleSave(); aktualisiere(); };
      }
      if (opt && opt.unter) {
        const u = a.unter;
        const uo = opt.unter.optionen.find((o) => o.v === u.status);
        const box = document.createElement('div');
        box.className = 'wb-unter';
        box.innerHTML = `<div class="wb-uq">${escHtml(opt.unter.titel)}</div>${auswahlKnoepfe(opt.unter.optionen, u.status)}`
          + (uo && uo.text ? `<label class="vp-textlabel wb-detail">${escHtml(uo.text.label)}
              <textarea class="vp-text wb-auto wb-utext" rows="3">${escHtml(u.text || '')}</textarea></label>` : '');
        box.querySelectorAll('.vp-opt').forEach((b) => {
          b.onclick = async () => { u.status = b.dataset.val; await saveNow(); await render(`.wb-item[data-pid="${p.id}"]`); };
        });
        const ut = box.querySelector('.wb-utext');
        if (ut) ut.oninput = (ev) => { u.text = ev.target.value; autoHoehe(ev.target); scheduleSave(); aktualisiere(); };
        card.appendChild(box);
      }
      if (opt && opt.fotos) await fotoBlock(card, p.id, opt.fotos.label, opt.fotos.min);

      // Notiz: eingeklappt, offen sobald etwas drinsteht.
      const hatNotiz = voll(a.notiz);
      card.insertAdjacentHTML('beforeend', `<button type="button" class="wb-notizbtn"${hatNotiz ? ' hidden' : ''}>+ Notiz</button>
        <label class="vp-textlabel wb-notiz"${hatNotiz ? '' : ' hidden'}>Notiz (freiwillig)
          <textarea class="vp-text wb-auto wb-notiztext" rows="2">${escHtml(a.notiz || '')}</textarea></label>`);
      const nb = card.querySelector('.wb-notizbtn'), nl = card.querySelector('.wb-notiz');
      nb.onclick = () => { nb.hidden = true; nl.hidden = false; autoHoehe(nl.querySelector('textarea')); nl.querySelector('textarea').focus(); };
      nl.querySelector('textarea').oninput = (ev) => { a.notiz = ev.target.value; autoHoehe(ev.target); scheduleSave(); };
    }

    if (p.typ === 'fortschritt') await fortschrittKarte(card, p, a);

    // Spannungsversorgung (v85.8): je Zeile (NWS, Filiale) die Knöpfe, bei „nicht vorhanden“ Pflichttext.
    if (p.typ === 'zeilen') {
      if (!a.bereiche) a.bereiche = {};
      const box = document.createElement('div');
      box.className = 'wb-bereiche';
      for (const u of p.zeilen) {
        if (!a.bereiche[u.id]) a.bereiche[u.id] = { status: null, text: '' };
        const x = a.bereiche[u.id];
        const o = p.optionen.find((q) => q.v === x.status);
        const row = document.createElement('div');
        row.className = 'wb-bereich' + (x.status ? ' gesetzt' : '');
        row.innerHTML = `<div class="wb-bname">${escHtml(u.label)}</div>` + auswahlKnoepfe(p.optionen, x.status);
        row.querySelectorAll('.vp-opt').forEach((b) => {
          b.onclick = async () => { x.status = b.dataset.val; await saveNow(); await render(`.wb-item[data-pid="${p.id}"]`); };
        });
        if (o && o.text) {
          row.insertAdjacentHTML('beforeend', `<label class="vp-textlabel wb-detail">${escHtml(o.text.label)}
            <textarea class="vp-text wb-auto wb-btext" rows="2">${escHtml(x.text || '')}</textarea></label>`);
          const ta = row.querySelector('.wb-btext');
          ta.oninput = () => { x.text = ta.value; autoHoehe(ta); scheduleSave(); aktualisiere(); };
        }
        box.appendChild(row);
      }
      card.appendChild(box);
    }

    // Hebebühnen vor Ort (v85.8): Anzahl, je Bühne ein Pflichtfoto (Nummer und Standort erkennbar).
    if (p.typ === 'buehnen') {
      const opts = [{ v: '0', label: '0 (alle abgeholt)', ampel: 'neutral' },
        { v: '1', label: '1', ampel: 'neutral' }, { v: '2', label: '2', ampel: 'neutral' }];
      card.insertAdjacentHTML('beforeend', '<div class="wb-uq">Anzahl Hebebühnen vor Ort</div>' + auswahlKnoepfe(opts, a.status));
      card.querySelectorAll('.wb-seg > .vp-opt').forEach((b) => {
        b.onclick = async () => { a.status = b.dataset.val; await saveNow(); await render(`.wb-item[data-pid="${p.id}"]`); };
      });
      for (const g of p.gruppen.slice(0, +a.status || 0)) {
        await fotoBlock(card, p.id + '-' + g.id, `${g.label}: Bühnennummer und Standort erkennbar (Pflicht, mindestens 1)`, 1);
      }
    }

    if (p.typ === 'frei') {
      card.insertAdjacentHTML('beforeend', `<textarea class="vp-text wb-auto wb-frei" rows="3" placeholder="Eintragen …">${escHtml(a.text || '')}</textarea>
        <div class="toolrow wb-freibtns">
          <button type="button" class="btn ghost wb-nichts${a.nichts ? ' active' : ''}">${escHtml(p.nichts)}</button>
          ${p.ausBautagebuch ? '<button type="button" class="btn ghost wb-btb">' + Icon('clipboard-list') + ' aus Bautagebuch übernehmen</button>' : ''}
        </div>`);
      const ta = card.querySelector('.wb-frei');
      const nichtsBtn = card.querySelector('.wb-nichts');
      // Pflichtfotos (fotosPflicht): erst sichtbar, sobald Text eingetragen ist – oder schon
      // Fotos da sind (Text danach wieder gelöscht: die Fotos sollen nicht unsichtbar werden).
      let pflichtBox = null;
      if (p.fotosPflicht) {
        pflichtBox = document.createElement('div');
        pflichtBox.className = 'wb-pflichtfotos';
        pflichtBox.hidden = !voll(a.text) && !(fotoZahl.get(p.id) || 0);
        await fotoBlock(pflichtBox, p.id, p.fotosPflicht.label, p.fotosPflicht.min);
      }
      ta.oninput = () => {
        a.text = ta.value;
        autoHoehe(ta);
        if (voll(a.text) && a.nichts) { a.nichts = false; nichtsBtn.classList.remove('active'); }
        if (pflichtBox) pflichtBox.hidden = !voll(a.text) && !(fotoZahl.get(p.id) || 0);
        scheduleSave(); aktualisiere();
      };
      nichtsBtn.onclick = async () => {
        if (a.nichts) { a.nichts = false; await saveNow(); await render(`.wb-item[data-pid="${p.id}"]`); return; }
        const nFotos = p.fotosPflicht ? (fotoZahl.get(p.id) || 0) : 0;
        if (voll(a.text) || nFotos) {
          const was = [voll(a.text) ? 'den eingetragenen Text' : '', nFotos ? `${nFotos} Foto(s)` : '']
            .filter(Boolean).join(' und ');
          const ok = await App.openConfirm('Eintrag verwerfen?',
            `<p>„${escHtml(p.nichts)}“ ersetzt ${was}. Das kann nicht rückgängig gemacht werden.</p>`, 'Ersetzen', true);
          if (!ok) return;
        }
        if (nFotos) await fotosVerwerfen(p.id);
        a.text = ''; a.nichts = true;
        await saveNow(); await render(`.wb-item[data-pid="${p.id}"]`);
      };
      const btb = card.querySelector('.wb-btb');
      if (btb) btb.onclick = () => ausBautagebuch(a);
      if (pflichtBox) card.appendChild(pflichtBox);
      if (p.fotosFrei) await fotoBlock(card, p.id, p.fotosFrei, 0);
    }

    if (p.typ === 'fotos' && !p.pflichtMin) {
      card.insertAdjacentHTML('beforeend', '<p class="hint wb-fotohint">Rein informativ für den Innendienst – unabhängig von der Bilddokumentation.</p>');
      for (const g of p.gruppen) await fotoBlock(card, p.id + '-' + g.id, g.label, 0);
    } else if (p.typ === 'fotos') {
      // Pflicht-Fotogruppe(n): bei „kein Fortschritt" ausgeblendet. Die Mindestzahl gilt für
      // alle Gruppen zusammen; bei einer Gruppe steht sie direkt in deren Beschriftung.
      if (!a.nichts) {
        const eine = p.gruppen.length === 1;
        const fehlt = (fotoZahl.get(p.id) || 0) < p.pflichtMin;
        for (const g of p.gruppen) {
          await fotoBlock(card, p.id + '-' + g.id,
            eine ? `${g.label} (Pflicht, mindestens ${p.pflichtMin})` : g.label, eine && fehlt ? p.pflichtMin : 0);
        }
      }
      card.insertAdjacentHTML('beforeend', `<div class="toolrow wb-freibtns">
          <button type="button" class="btn ghost wb-nichts${a.nichts ? ' active' : ''}">${escHtml(p.nichts)}</button>
        </div>`);
      card.querySelector('.wb-nichts').onclick = async () => {
        if (!a.nichts) {
          const nFotos = fotoZahl.get(p.id) || 0;
          if (nFotos) {
            const ok = await App.openConfirm('Fotos verwerfen?',
              `<p>„${escHtml(p.nichts)}“ entfernt ${nFotos} Foto(s) aus diesem Punkt. Das kann nicht rückgängig gemacht werden.</p>`,
              'Entfernen', true);
            if (!ok) return;
            await fotosVerwerfen(p.id);
          }
        }
        a.nichts = !a.nichts;
        await saveNow(); await render(`.wb-item[data-pid="${p.id}"]`);
      };
    }
    return card;
  }

  // Zustand von Karten, Abschnitten und Zählern nachziehen, ohne die Liste neu zu bauen –
  // sonst verlöre das Textfeld beim Tippen den Fokus.
  function aktualisiere() {
    if (!current) return;
    for (const p of allePunkte()) {
      const el = document.querySelector(`.wb-item[data-pid="${p.id}"]`);
      if (!el || !istPflicht(p)) continue;
      const ok = punktFertig(p);
      el.classList.toggle('done', ok);
      el.classList.toggle('missing', pruefModus && !ok);
    }
    for (const s of abschnitte()) {
      const st = abschnittStand(s);
      const head = document.querySelector(`.wb-sec[data-sid="${s.id}"]`);
      if (!head) continue;
      const ok = st.fertig >= st.gesamt;
      // Haken-Effekt nur, wenn der Abschnitt gerade eben vollständig geworden ist.
      const key = current.kw + ':' + s.id;
      if (ok && secStand.get(key) === false) App.pop(head.querySelector('.grp-folder'));
      secStand.set(key, ok);
      head.style.setProperty('--p', st.gesamt ? (st.fertig / st.gesamt).toFixed(3) : 0);
      head.classList.toggle('done', ok);
      head.classList.toggle('missing', pruefModus && !ok);
      head.querySelector('.wb-sec-stat').textContent = st.gesamt && st.fertig >= st.gesamt
        ? (st.gesamt === 1 ? 'erledigt' : `alle ${st.gesamt} erledigt`) : `${st.fertig} von ${st.gesamt} erledigt`;
      head.querySelector('.wb-sec-stat').classList.toggle('done', ok);
    }
    for (const p of allePunkte()) {
      const sub = document.querySelector(subSel(p.id));
      if (sub) subKopfStand(sub, p);
    }
    const kopf = $('#wbKopf');
    if (kopf) {
      kopf.classList.toggle('done', kopfFertig());
      kopf.classList.toggle('missing', pruefModus && !kopfFertig());
    }
    const g = stand();
    const z = $('#wbStand');
    if (z) {
      z.textContent = `${g.fertig}/${g.gesamt} beantwortet`;
      z.classList.toggle('done', g.fertig >= g.gesamt);
    }
    renderFortschritt();
  }

  // Neuaufbau ohne Springen: Die Liste entsteht außerhalb der Seite und ersetzt die alte
  // in einem Schritt. Vorher wurde der Container geleert und Karte für Karte (mit Wartezeit
  // auf die Fotos) neu befüllt – die Seite war dazwischen kurz, und der Browser schob die
  // Ansicht nach oben. Zusätzlich bleibt das angetippte Element (Anker) auf derselben Höhe
  // am Bildschirm, auch wenn sich darüber etwas verändert (z. B. ein Textfeld klappt auf).
  let renderGen = 0;
  let secStand = new Map();     // Abschnitt vollständig? (für den Haken-Effekt)
  let aufgeklappt = null;       // Selektor des gerade geöffneten Ordnerkopfs – wird weich aufgezogen
  let klappt = false;           // läuft gerade eine Umschaltung? (weitere Tipps werden gemerkt)
  let offenSub = new Set();     // geöffneter Unterordner in Abschnitt 3 (pid), höchstens einer
  const secSel = (sid) => `.wb-sec[data-sid="${sid}"]`;
  const subSel = (pid) => `.wb-sub[data-pid="${pid}"]`;
  function ankerVon(el) {
    const k = el && el.closest && el.closest('.wb-item, .wb-sec, .wb-sub');
    if (!k) return null;
    if (k.classList.contains('wb-sec')) return secSel(k.dataset.sid);
    if (k.classList.contains('wb-sub')) return subSel(k.dataset.pid);
    return `.wb-item[data-pid="${k.dataset.pid}"]`;
  }

  // Ordner auf-/zuklappen wie in der Bilddoku (App.treeUmschalten): Der bisher offene Ordner
  // derselben Ebene klappt sichtbar zu, der angetippte Kopf bleibt dabei unter dem Finger
  // stehen; ein frisch geöffneter Ordner gleitet danach unter die Kopfleiste (render()).
  // ebene: '.wb-sec' oder '.wb-sub'; umschalten() stellt offen/offenSub um und liefert, ob
  // der Ordner jetzt offen ist.
  // Kein Input-Lockout (v84.3): Tipp während einer laufenden Umschaltung wird gemerkt (der
  // jüngste zählt), die Zuklapp-Animation sofort beendet, danach läuft der Tipp regulär.
  let wartend = null;
  let zuBody = null;
  async function klappen(ebene, anker, umschalten) {
    if (klappt) {
      wartend = { ebene, anker, umschalten };
      if (zuBody && zuBody.getAnimations) zuBody.getAnimations().forEach((a) => { try { a.finish(); } catch (e) { /* egal */ } });
      return;
    }
    klappt = true;
    try {
      const kopf = document.querySelector(`#wbAbschnitte ${ebene}.open`);
      const body = kopf && kopf.nextElementSibling;
      if (body && (body.classList.contains('wb-sec-body') || body.classList.contains('wb-sub-body'))) {
        kopf.classList.add('zu');
        const halt = App.halteKopf(document.querySelector(anker));
        zuBody = body;
        await App.animClose(body);
        zuBody = null;
        halt.jetzt();
        halt.stop();
      }
      if (umschalten()) aufgeklappt = anker;
      await render(anker);
    } finally {
      klappt = false;
      zuBody = null;
    }
    if (wartend) {
      const w = wartend;
      wartend = null;
      await klappen(w.ebene, w.anker, w.umschalten);
    }
  }

  // Ab katalog 2 steht jeder Punkt in Abschnitt 3 in einem eigenen Unterordner (v82.4).
  const alsOrdner = (s, p) => p.typ === 'fortschritt' || (current && current.katalog >= 2 && s.id === 's3');

  // Kopf eines Gewerk-Unterordners nachziehen: Zähler = Baufortschritt („3/7“, „fertig“ …),
  // Balken = Anteil fertig, ✓/grün sobald das Gewerk vollständig beantwortet ist.
  // Einfache Punkte zeigen die gewählte Antwort; Balken voll und Name grün bei grüner Ampel.
  function subKopfStand(head, p) {
    const a = current.antworten[p.id] || {};
    if (p.typ === 'zeilen') {
      const st = fortschrittStand(p, a);
      const ok = punktFertig(p);
      const gruen = st.ampel === 'gruen';
      head.style.setProperty('--p', st.anteilFertig.toFixed(3));
      head.classList.toggle('done', ok);
      head.classList.toggle('fertig', gruen);
      head.classList.toggle('missing', pruefModus && !ok);
      const stat = head.querySelector('.wb-sub-stat');
      const beantwortet = p.zeilen.every((u) => bereichVon(a, u.id).status);
      stat.querySelector('.stat-txt').textContent = !beantwortet ? 'offen' : gruen ? 'vorhanden' : 'nicht vorhanden';
      stat.classList.toggle('done', gruen);
      stat.querySelector('.stat-ck').hidden = !ok;
      return;
    }
    if (p.typ !== 'fortschritt') {
      const opt = (p.optionen || []).find((o) => o.v === a.status);
      const gruen = !!opt && opt.ampel === 'gruen';
      const ok = punktFertig(p);
      head.style.setProperty('--p', gruen ? 1 : 0);
      head.classList.toggle('done', ok);
      head.classList.toggle('fertig', gruen);
      head.classList.toggle('missing', pruefModus && !ok);
      const stat = head.querySelector('.wb-sub-stat');
      stat.querySelector('.stat-txt').textContent = opt ? (opt.kurz || opt.label.replace(/^noch /, '')) : 'offen';
      stat.classList.toggle('done', gruen);
      stat.querySelector('.stat-ck').hidden = !ok;
      return;
    }
    const st = fortschrittStand(p, a);
    const zaehler = a.status === 'teilweise' && st.gesamt ? `${st.fertig}/${st.gesamt}`
      : a.status === 'fertig' ? 'fertig' : a.status === 'nicht' ? 'nicht begonnen' : 'offen';
    const ok = punktFertig(p);
    head.style.setProperty('--p', st.anteilFertig.toFixed(3));
    head.classList.toggle('done', ok);
    head.classList.toggle('fertig', a.status === 'fertig' || (!!st.gesamt && st.fertig >= st.gesamt));
    head.classList.toggle('missing', pruefModus && !ok);
    const stat = head.querySelector('.wb-sub-stat');
    stat.querySelector('.stat-txt').textContent = zaehler;
    stat.classList.toggle('done', a.status === 'fertig');
    stat.querySelector('.stat-ck').hidden = !ok;
  }

  async function render(anker) {
    const job = App.getCurrentJob();
    const cont = $('#wbAbschnitte');
    if (!job || !cont || !current) return;
    const gen = ++renderGen;
    setupInputs();
    const sel0 = anker || ankerVon(document.activeElement);
    const altEl = sel0 ? document.querySelector(sel0) : null;
    const altTop = altEl ? altEl.getBoundingClientRect().top : null;
    const alteUrls = activeUrls;
    activeUrls = [];

    // KW-Auswahl und Kopf
    const sel = $('#wbKw');
    sel.innerHTML = kwListe(job).map((k) => {
      const hat = liste(job).some((b) => b.kw === k);
      return `<option value="${escAttr(k)}"${k === current.kw ? ' selected' : ''}>${escHtml(kwText(k))} · ${escHtml(zeitraumText(k))}${hat ? ' ✓' : ''}</option>`;
    }).join('');
    const gp = $('#wbGespraech');
    if (document.activeElement !== gp) gp.value = current.gespraechspartner || '';

    const frag = document.createDocumentFragment();
    const ABS = abschnitte();
    for (let i = 0; i < ABS.length; i++) {
      const s = ABS[i];
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'wb-sec' + (offen.has(s.id) ? ' open' : '');
      head.dataset.sid = s.id;
      head.innerHTML = `<span class="chev">${Icon('chevron-right')}</span><span class="grp-folder" aria-hidden="true">${Icon('folder', 'zu')}${Icon('folder-open', 'auf')}${Icon('folder-check', 'zu-fertig')}${Icon('folder-open-check', 'auf-fertig')}</span>
        <span class="wb-sec-nr">${i + 1}.</span><span class="kopf-text"><span class="wb-sec-name">${escHtml(s.titel)}</span>
        <span class="grp-stat wb-sec-stat"></span></span>`;
      // Immer nur ein Abschnitt offen; beim Wechsel sind dessen Unterordner wieder zu.
      head.onclick = () => klappen('.wb-sec', secSel(s.id), () => {
        const auf = !offen.has(s.id);
        offen = auf ? new Set([s.id]) : new Set();
        offenSub = new Set();
        return auf;
      });
      frag.appendChild(head);
      if (!offen.has(s.id)) continue;
      const body = document.createElement('div');
      body.className = 'wb-sec-body';
      for (const p of s.punkte) {
        if (!alsOrdner(s, p)) { body.appendChild(await karte(p)); continue; }
        // Gewerk bzw. Punkt als Unterordner (wie die Unterordner der Bilddoku).
        const sub = document.createElement('button');
        sub.type = 'button';
        sub.className = 'wb-sub' + (offenSub.has(p.id) ? ' open' : '');
        sub.dataset.pid = p.id;
        sub.innerHTML = `<span class="chev">${Icon('chevron-right')}</span>
          <span class="kopf-text"><span class="wb-sub-name">${escHtml(p.titel)}</span>
          <span class="grp-stat wb-sub-stat"><span class="stat-ck" hidden>${Icon('check')}</span><span class="stat-txt"></span></span></span>`;
        sub.onclick = () => klappen('.wb-sub', subSel(p.id), () => {
          const auf = !offenSub.has(p.id);
          offenSub = auf ? new Set([p.id]) : new Set();
          return auf;
        });
        body.appendChild(sub);
        if (!offenSub.has(p.id)) continue;
        const subBody = document.createElement('div');
        subBody.className = 'wb-sub-body';
        subBody.appendChild(await karte(p));
        body.appendChild(subBody);
      }
      frag.appendChild(body);
    }
    if (gen !== renderGen) { activeUrls.forEach((u) => URL.revokeObjectURL(u)); activeUrls = alteUrls; return; }
    cont.replaceChildren(frag);
    alteUrls.forEach((u) => URL.revokeObjectURL(u));
    cont.querySelectorAll('textarea.wb-auto').forEach(autoHoehe);
    renderArchiv();
    aktualisiere();
    if (altTop != null) {
      const neu = document.querySelector(sel0);
      if (neu) window.scrollBy(0, neu.getBoundingClientRect().top - altTop);
    }
    if (aufgeklappt) {
      const kopf = cont.querySelector(aufgeklappt);
      aufgeklappt = null;
      const body = kopf && kopf.nextElementSibling;
      if (body && (body.classList.contains('wb-sec-body') || body.classList.contains('wb-sub-body'))) {
        App.animOpen(body, App.kopfNachOben(kopf));
      }
      App.dreheChev(kopf);
    }
  }

  function renderArchiv() {
    const job = App.getCurrentJob();
    const cont = $('#wbArchiv');
    if (!job || !cont) return;
    const alle = liste(job).slice().sort((a, b) => String(b.kw).localeCompare(String(a.kw)));
    if (!alle.length) { cont.innerHTML = '<p class="hint">Noch kein Wochenbericht gespeichert.</p>'; return; }
    cont.innerHTML = '';
    for (const b of alle) {
      const div = document.createElement('div');
      div.className = 'diary-arch-item' + (current && b.id === current.id ? ' active' : '');
      const info = b.exportiertAm
        ? 'Word erstellt am ' + new Date(b.exportiertAm).toLocaleDateString('de-DE')
        : 'noch kein Word-Bericht';
      div.innerHTML = `<div class="da-main">
          <div class="da-date">${escHtml(kwText(b.kw))} · ${escHtml(zeitraumText(b.kw))}</div>
          <div class="da-snip">${escHtml((b.gespraechspartner ? 'Gesprächspartner: ' + b.gespraechspartner + ' · ' : '') + info)}</div>
        </div>
        <span class="da-go">öffnen ${Icon('chevron-right', 'i-sm')}</span>
        <button class="da-del" title="Bericht löschen" aria-label="Bericht löschen">${Icon('trash-2')}</button>`;
      const open = async () => { await oeffne(b.kw); window.scrollTo(0, 0); };
      div.querySelector('.da-main').onclick = open;
      div.querySelector('.da-go').onclick = open;
      div.querySelector('.da-del').onclick = (ev) => { ev.stopPropagation(); loeschen(b); };
      cont.appendChild(div);
    }
  }

  // Bericht einer KW öffnen – vorhandenen, sonst einen neuen (erst bei Eingabe gespeichert).
  async function oeffne(kw) {
    await flush();
    const job = App.getCurrentJob();
    current = liste(job).find((b) => b.kw === kw);
    if (!current) { current = leer(kw); vorbelegen(job, current); }
    pruefModus = false;
    await zaehleFotos();
    // Den ersten unvollständigen Abschnitt aufklappen.
    offen = new Set();
    offenSub = new Set();
    const erster = abschnitte().find((s) => { const st = abschnittStand(s); return st.fertig < st.gesamt; });
    if (erster) offen.add(erster.id);
    await render();
  }

  async function loeschen(b) {
    const job = App.getCurrentJob();
    const praefix = NS + b.id + '__';
    const fotos = (await DB.getAllPhotos(job.id)).filter((p) => typeof p.nodeKey === 'string' && p.nodeKey.indexOf(praefix) === 0);
    const ok = await App.openConfirm('Wochenbericht löschen?',
      `<p>Wochenbericht <b>${escHtml(kwText(b.kw))}</b> wirklich löschen?</p>
       <p class="hint">${fotos.length ? fotos.length + ' Foto(s) werden mit gelöscht. ' : ''}Das kann nicht rückgängig gemacht werden.</p>`,
      'Löschen', true);
    if (!ok) return;
    for (const p of fotos) await DB.deletePhotoById(p.id);
    job.wochenberichte = liste(job).filter((x) => x.id !== b.id);
    await App.saveCurrentJob();
    if (current && current.id === b.id) current = null;
    await oeffne(current ? current.kw : kwKey(isoWoche(new Date())));
    App.toast('Wochenbericht gelöscht');
  }

  // --------------------------------------------------- aus Bautagebuch übernehmen
  const WT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  async function ausBautagebuch(a) {
    const job = App.getCurrentJob();
    const o = kwParse(current.kw);
    const mo = montag(o), so = plusTage(mo, 6);
    const von = Datum.heute(mo), bis = Datum.heute(so);
    const eintraege = (await DB.listDiary(job.id))
      .filter((d) => d.datum >= von && d.datum <= bis && voll(d.taetigkeiten))
      .sort((x, y) => (x.datum < y.datum ? -1 : x.datum > y.datum ? 1 : x.einsatz - y.einsatz));
    // Ab v83.13 kann ein Tag zwei Einsätze haben: unter EINER Tagesüberschrift zusammenfassen,
    // vor dem 2. Einsatz steht die Zeile „2. Einsatz:".
    const tage = [];
    for (const d of eintraege) {
      const letzter = tage[tage.length - 1];
      if (letzter && letzter.datum === d.datum) letzter.teile.push(d);
      else tage.push({ datum: d.datum, teile: [d] });
    }
    if (!tage.length) { App.toast(`Keine Bautagebuch-Tätigkeiten in ${kwText(current.kw)} gefunden.`); return; }
    // Je Tag: „Mo 12.10.:" als eigene Zeile, darunter die Tätigkeiten mit den Zeilenumbrüchen
    // aus dem Bautagebuch (Leerzeilen darin entfallen), zwischen den Tagen eine Leerzeile.
    // Steht so schon im Textfeld – der Word-Bericht übernimmt es 1:1.
    const text = tage.map((d) => {
      const dt = new Date(d.datum + 'T12:00:00');
      const zeilen = [];
      for (const teil of d.teile) {
        if (d.teile.length > 1 && teil.einsatz > 1) zeilen.push(`${teil.einsatz}. Einsatz:`);
        zeilen.push(...String(teil.taetigkeiten).split(/\r?\n/)
          .map((z) => z.replace(/\s+/g, ' ').trim()).filter(Boolean));
      }
      return `${WT[dt.getDay()]} ${kurz(dt)}:\n${zeilen.join('\n')}`;
    }).join('\n\n');
    if (voll(a.text)) {
      const ok = await App.openConfirm('Text ersetzen?',
        '<p>Im Feld steht schon etwas. Durch die Tätigkeiten aus dem Bautagebuch ersetzen?</p>', 'Ersetzen');
      if (!ok) return;
    }
    a.text = text; a.nichts = false;
    await saveNow(); await render('.wb-item[data-pid="a1"]');
    App.toast(`${tage.length} Bautagebuch-Tag(e) übernommen`);
  }

  // ----------------------------------------------------------- Pflicht prüfen
  async function markiereOffene() {
    const fehlend = pflichtPunkte().filter((p) => !punktFertig(p));
    // Nur den ersten Abschnitt mit offenen Punkten aufklappen (immer nur einer offen);
    // die übrigen betroffenen zeigen ihren roten Zustand an der Kopfzeile.
    const erster = abschnitte().find((s) => s.punkte.some((p) => fehlend.includes(p)));
    offen = new Set(erster ? [erster.id] : []);
    // Steht der erste offene Punkt dort in einem Unterordner, diesen aufklappen.
    const erstesGewerk = erster && erster.punkte.find((p) => fehlend.includes(p));
    offenSub = new Set(erstesGewerk && alsOrdner(erster, erstesGewerk) ? [erstesGewerk.id] : []);
    pruefModus = true;
    await render();                        // setzt über aktualisiere() die roten Markierungen
    const kopf = $('#wbKopf');
    const erstes = !kopfFertig() ? kopf : document.querySelector('.wb-item.missing, .wb-sub.missing');
    if (erstes) erstes.scrollIntoView({ behavior: App.sanft(), block: 'center' });
    return fehlend.length + (kopfFertig() ? 0 : 1);
  }

  // ------------------------------------------------------------- Word-Bericht
  const AMPEL = {
    gruen: { fill: 'D7F0DF', color: '1F7A43', zeichen: '✓' },
    gelb: { fill: 'FFF1C7', color: '8A5A00', zeichen: '◐' },
    rot: { fill: 'F9D9D5', color: 'B03224', zeichen: '!' },
    grau: { fill: 'ECEFF2', color: '5A6672', zeichen: '–' },
  };
  const BLAU = '1F4E78';

  // Fotos für den Bericht verkleinern: in der App sind sie bis 2560 px groß, im Word-
  // Dokument reichen ~1400 px. Spart bei vielen Fotos zweistellige MB in der Mail.
  async function verkleinern(blob) {
    try {
      const bmp = await createImageBitmap(blob);
      const MAX = 1400;
      const f = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
      if (f >= 1) { bmp.close(); return blob; }
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * f); c.height = Math.round(bmp.height * f);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      return await new Promise((res) => c.toBlob((b) => res(b || blob), 'image/jpeg', 0.82));
    } catch (e) {
      return blob;
    }
  }
  async function fotoItems(pid) {
    const out = [];
    for (const ph of await fotosVon(pid)) out.push({ blob: await verkleinern(ph.blob), caption: ph.caption || '' });
    return out;
  }

  // Inhalt des Datenteils im Word-Bericht: Kopf + alle Punkte aus Abschnitt 3 mit Stand.
  // Gesamtampel: rot, sobald irgendein Punkt des Berichts rot ist; grün, wenn alles in
  // Abschnitt 3 grün ist; sonst gelb. Feldnamen nicht ändern – das AVL-Tool liest sie.
  function berichtsDaten(h) {
    const o = kwParse(current.kw);
    const s3 = abschnitte().find((s) => s.id === 's3');
    const punkte = s3.punkte.map((p) => {
      const a = current.antworten[p.id] || {};
      const at = antwortText(p);
      const d = { id: p.id, titel: p.titel, status: a.status || '', text: at.text, ampel: at.ampel };
      if (p.typ === 'fortschritt') {
        const st = fortschrittStand(p, a);
        if (st.gesamt) Object.assign(d, { fertig: st.fertig, gesamt: st.gesamt });
        if (p.schraenke && a.anzahl) d.anzahl = +a.anzahl;
        // Offene Bereiche mit ihrem Text („Aktenraum: Decke fehlt“)
        const offen = a.status === 'teilweise' ? sichtbareUnter(p, a)
          .map((u) => [u, bereichVon(a, u.id)]).filter(([, x]) => x.status === 'teilweise' && voll(x.text))
          .map(([u, x]) => (u.schrank ? `Schrank ${u.schrank} ${u.label}` : u.label) + ': ' + x.text.trim()) : [];
        if (offen.length) d.offen = offen.join('; ');
      }
      if (p.typ !== 'fortschritt' && voll(a.text)) d.offen = a.text.trim();
      if (p.typ === 'zeilen') {          // Spannungsversorgung: je Zeile Status, Texte als „offen“
        d.zeilen = Object.fromEntries(p.zeilen.map((u) => [u.id, bereichVon(a, u.id).status || '']));
        const t = p.zeilen.map((u) => [u, bereichVon(a, u.id)]).filter(([, x]) => x.status === 'nein' && voll(x.text))
          .map(([u, x]) => u.label + ': ' + x.text.trim());
        if (t.length) d.offen = t.join('; ');
      }
      return d;
    });
    const alle = allePunkte().filter((p) => p.typ !== 'fotos').map((p) => antwortText(p).ampel);
    const gesamt = alle.includes('rot') ? 'rot' : punkte.every((p) => p.ampel === 'gruen') ? 'gruen' : 'gelb';
    const daten = {
      format: 1, appVersion: App.APP_VERSION, kw: current.kw, jahr: o.jahr, woche: o.woche,
      zeitraum: zeitraumText(current.kw), filiale: h.filiale || '', ort: h.ort || '',
      gespraechspartner: current.gespraechspartner || '', erstellt: new Date().toISOString(),
      gesamtampel: gesamt, punkte,
    };
    // v85.13: Abschnitt Hebebühnen für die AVL-Übersicht – Text und Ampel wie die Kastenzeile.
    if (abschnitte().some((s) => s.id === 's8')) {
      const st = buehnenStand(current);
      const a1 = current.antworten.h1 || {};
      const hb = { text: st.text, ampel: st.ampel, einbringen: a1.status || '',
        anzahl: statusVon(current, 'h2') || '', zweiteGebraucht: statusVon(current, 'h3') || '' };
      if (a1.status === 'probleme' && voll(a1.text)) hb.offen = a1.text.trim();
      daten.hebebuehnen = hb;
    }
    return daten;
  }

  // Antwort eines Punkts als Klartext + Ampel für die Übersicht.
  function antwortText(p) {
    const a = current.antworten[p.id] || {};
    if (p.typ === 'buehnen') {
      if (!['0', '1', '2'].includes(a.status)) return { text: 'offen', ampel: 'rot' };
      const n = +a.status;
      const text = n === 0 ? 'alle abgeholt' : n === 1 ? '1 Hebebühne vor Ort' : `${n} Hebebühnen vor Ort`;
      return { text, ampel: n === 0 ? 'grau' : 'gruen' };
    }
    if (p.typ === 'fortschritt' || p.typ === 'zeilen') {
      const st = fortschrittStand(p, a);
      return { text: st.text, ampel: st.ampel };
    }
    if (p.typ === 'frei') {
      if (a.nichts) return { text: p.nichts.replace(/^–\s*|\s*–$/g, ''), ampel: 'grau' };
      return { text: 'siehe Abschnitt', ampel: 'gruen' };
    }
    const opt = p.optionen.find((o) => o.v === a.status);
    if (!opt) return { text: 'offen', ampel: 'rot' };
    let text = opt.label;
    let ampel = opt.ampel;
    if (opt.unter) {
      const uo = opt.unter.optionen.find((o) => o.v === (a.unter || {}).status);
      if (uo) {
        text += ` · ${opt.unter.titel}: ${uo.label}`;
        if (uo.ampel === 'rot') ampel = 'rot';
      }
    }
    return { text, ampel };
  }

  // Ampel eines Foto-Punkts: Pflicht-Fotos erledigt = grün, sonst neutral.
  function fotoAmpel(p) {
    const a = current.antworten[p.id] || {};
    return p.pflichtMin && !a.nichts ? AMPEL.gruen : AMPEL.grau;
  }

  // „Was fehlt? (Pflichtfeld)" -> „Was fehlt" – im Bericht folgt direkt der Doppelpunkt.
  const labelKurz = (l) => String(l).replace(/\s*\(Pflichtfeld\)/, '').replace(/[?:]\s*$/, '');

  // Balken für die Word-Tabelle „Baufortschritt“: eine randlose, schmale Tabelle aus bis zu
  // drei schattierten Zellen (grün fertig, gelb teilweise, grau Rest). breite in Twips.
  const BALKEN_FARBEN = ['3A9D5D', 'E0A100', 'DDE2E7'];
  function balkenXml(st, breite) {
    if (st.felder) return felderXml(st.felder, breite);
    if (st.stufen) return stufenXml(st, breite);
    const anteile = [st.anteilFertig, st.anteilTeil, Math.max(0, 1 - st.anteilFertig - st.anteilTeil)];
    const teile = anteile.map((x, i) => [Math.round(x * breite), BALKEN_FARBEN[i]]).filter(([w]) => w > 0);
    const rest = breite - teile.reduce((s, [w]) => s + w, 0);
    if (teile.length) teile[teile.length - 1][0] += rest;
    const ohne = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((s) => `<w:${s} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`).join('');
    const leer = (sz) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${sz * 10}" w:lineRule="exact"/>`
      + `<w:rPr><w:sz w:val="${sz}"/></w:rPr></w:pPr></w:p>`;
    const zellen = teile.map(([w, c]) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>`
      + `<w:shd w:val="clear" w:color="auto" w:fill="${c}"/></w:tcPr>${leer(2)}</w:tc>`).join('');
    return '<w:tbl><w:tblPr>'
      + `<w:tblW w:w="${breite}" w:type="dxa"/><w:tblBorders>${ohne}</w:tblBorders><w:tblLayout w:type="fixed"/>`
      + '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>'
      + `<w:tblGrid>${teile.map(([w]) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
      + `<w:tr><w:trPr><w:trHeight w:val="220" w:hRule="exact"/></w:trPr>${zellen}</w:tr></w:tbl>` + leer(2);
  }
  // Felder (v85.10, Spannungsversorgung und Hebebühnen): n gleich breite, beschriftete Zellen.
  const FELD_FARBEN = { f: ['3A9D5D', 'FFFFFF'], t: ['E0A100', 'FFFFFF'], r: ['C0392B', 'FFFFFF'], o: ['DDE2E7', '5A6672'] };
  function felderXml(felder, breite) {
    return stufenXml({ stufen: felder.map((x) => ({ label: x.label, farben: FELD_FARBEN[x.farbe] || FELD_FARBEN.o })) }, breite);
  }
  // NWS: drei gleich breite, beschriftete Abschnitte; erreichte gefüllt (gelb, im Serverraum grün).
  function stufenXml(st, breite) {
    const n = st.stufen.length;                       // NWS 3, Felder (v85.10) 1–3
    const w = Math.floor(breite / n);
    const breiten = st.stufen.map((_, i) => (i < n - 1 ? w : breite - (n - 1) * w));
    const weiss = (s) => `<w:${s} w:val="single" w:sz="12" w:space="0" w:color="FFFFFF"/>`;
    const zellen = st.stufen.map((x, i) => {
      const fill = x.farben ? x.farben[0] : x.an ? BALKEN_FARBEN[st.farbe === 'f' ? 0 : 1] : BALKEN_FARBEN[2];
      const farbe = x.farben ? x.farben[1] : x.an ? 'FFFFFF' : '5A6672';
      return `<w:tc><w:tcPr><w:tcW w:w="${breiten[i]}" w:type="dxa"/><w:tcBorders>${weiss('left')}${weiss('right')}</w:tcBorders>`
        + `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/><w:vAlign w:val="center"/></w:tcPr>`
        + '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>'
        + `<w:r><w:rPr><w:b/><w:color w:val="${farbe}"/><w:sz w:val="14"/></w:rPr><w:t>${x.label}</w:t></w:r></w:p></w:tc>`;
    }).join('');
    const ohne = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((s) => `<w:${s} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`).join('');
    return '<w:tbl><w:tblPr>'
      + `<w:tblW w:w="${breite}" w:type="dxa"/><w:tblBorders>${ohne}</w:tblBorders><w:tblLayout w:type="fixed"/>`
      + '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>'
      + `<w:tblGrid>${breiten.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>`
      + `<w:tr><w:trPr><w:trHeight w:val="260" w:hRule="exact"/></w:trPr>${zellen}</w:tr></w:tbl>`
      + '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>';
  }
  // Zeichen und Farbe je Status eines Unterpunkts im Detailteil.
  const BEREICH_WORD = {
    fertig: { zeichen: '✓', color: '1F7A43', zusatz: '' },
    teilweise: { zeichen: '◐', color: '8A5A00', zusatz: ' – teilweise' },
    nicht: { zeichen: '○', color: '5A6672', zusatz: ' – noch nicht begonnen' },
    entfaellt: { zeichen: '–', color: '5A6672', zusatz: ' (entfällt)' },
  };

  async function erzeugeWord() {
    const job = App.getCurrentJob();
    const h = job.header || {};
    const doc = Docx.create();
    const o = kwParse(current.kw);
    const ABS = abschnitte();

    // Briefkopf: Titel und Eckdaten links, Logo rechts.
    await doc.letterhead([
      Docx.pStyled('Wochenbericht Baustelle', { bold: true, sz: 36, color: BLAU, after: 0 }),
      Docx.pStyled(`${kwText(current.kw)} · ${zeitraumText(current.kw)}`, { bold: true, sz: 26, color: '2E6BA8', after: 160 }),
      Docx.pStyled('Filiale / Bauvorhaben: ' + (h.filiale || ''), { after: 0 }),
      Docx.pStyled('Ort: ' + (h.ort || ''), { after: 0 }),
      Docx.pStyled('Beauftragung: ' + (h.beauftragung || 'NFK Vollverkabelung'), { after: 0 }),
      Docx.pStyled('Gesprächspartner vor Ort: ' + current.gespraechspartner, { after: 0 }),
      Docx.pStyled('Erstellt am: ' + new Date().toLocaleDateString('de-DE'), { color: '5A6672', sz: 20, after: 0 }),
    ]);
    doc.push(Docx.pEmpty());

    // Baufortschritt (ab katalog 2): je Gewerk Stand und Balken, Klick springt zur Karte.
    const gewerke = [];
    ABS.forEach((s, i) => s.punkte.forEach((p, k) => {
      if (imKasten(p)) gewerke.push({ p, nr: `${i + 1}.${k + 1}`, anker: `P${i + 1}_${k + 1}` });
    }));
    // v85.10: am Ende eine Zeile „6. Hebebühnen“ für den ganzen Abschnitt; Klick springt zu A6.
    const iBuehnen = ABS.findIndex((s) => s.id === KASTEN_BUEHNEN.id);
    if (gewerke.length && iBuehnen >= 0) gewerke.push({ p: KASTEN_BUEHNEN, nr: `${iBuehnen + 1}.`, anker: `A${iBuehnen + 1}` });
    if (gewerke.length) {
      doc.push(Docx.pBar('Baufortschritt', BLAU));
      const WF = [3200, 3238, 3200];
      const frows = [{ header: true, cells: [
        { text: 'Gewerk', bold: true, fill: 'DCE6F1', color: BLAU },
        { text: 'Stand', bold: true, fill: 'DCE6F1', color: BLAU },
        { text: 'Fortschritt', bold: true, fill: 'DCE6F1', color: BLAU },
      ] }];
      for (const g of gewerke) {
        const st = fortschrittStand(g.p, current.antworten[g.p.id]);
        const am = AMPEL[st.ampel] || AMPEL.grau;
        frows.push({ cells: [
          { text: `${g.nr}  ${g.p.titel}`, bold: true, anker: g.anker },
          { text: st.text, color: am.color, bold: true },
          { xml: balkenXml(st, WF[2] - 200) },
        ] });
      }
      doc.push(Docx.table(frows, WF), Docx.pEmpty());
    }

    // Ampel-Übersicht – ab katalog 2 (mit Baufortschritt-Tabelle) immer auf Seite 2 (v83.5).
    const uebersichtStart = doc.mark();
    doc.push(Docx.pBar('Übersicht', BLAU, null, gewerke.length ? 0 : undefined));
    if (gewerke.length) doc.pageBreakBefore(uebersichtStart);
    const W = [4300, 4000, 1338];
    const rows = [{ header: true, cells: [
      { text: 'Punkt', bold: true, fill: 'DCE6F1', color: BLAU },
      { text: 'Antwort', bold: true, fill: 'DCE6F1', color: BLAU },
      { text: 'Status', bold: true, fill: 'DCE6F1', color: BLAU, align: 'center' },
    ] }];
    // Punkte sind nummeriert (3.4) wie die Karten im Detailteil; ein Klick auf Abschnitt
    // oder Punkt springt in Word bzw. im PDF dorthin (Textmarken A3 / P3_4).
    ABS.forEach((s, i) => {
      rows.push({ cells: [{ text: `${i + 1}. ${s.titel}`, bold: true, fill: 'F3F6F9', color: BLAU, anker: `A${i + 1}` },
        { text: '', fill: 'F3F6F9' }, { text: '', fill: 'F3F6F9' }] });
      for (const [k, p] of s.punkte.entries()) {
        const nr = `${i + 1}.${k + 1}  `;
        const anker = `P${i + 1}_${k + 1}`;
        if (p.typ === 'fotos') {
          const n = fotoZahl.get(p.id) || 0;
          const a = current.antworten[p.id] || {};
          const pflicht = !!p.pflichtMin;
          const text = pflicht && a.nichts ? p.nichts.replace(/^–\s*|\s*–$/g, '') : (n ? n + ' Foto(s)' : 'keine');
          const am = fotoAmpel(p);
          rows.push({ cells: [{ text: nr + p.titel.replace(/\s*\(.*\)$/, ''), sz: 20, anker }, { text, sz: 20 },
            { text: am.zeichen, fill: am.fill, color: am.color, bold: true, align: 'center' }] });
          continue;
        }
        const at = antwortText(p);
        const am = AMPEL[at.ampel] || AMPEL.grau;
        rows.push({ cells: [{ text: nr + p.titel, sz: 20, anker }, { text: at.text, sz: 20 },
          { text: am.zeichen, fill: am.fill, color: am.color, bold: true, align: 'center' }] });
      }
    });
    // Legende direkt unter der Tabelle, ohne Leerzeile (v83.6).
    // Etwas kompakter (v83.7), damit Tabelle und Legende zusammen auf Seite 2 passen.
    doc.push(Docx.table(rows, W, gewerke.length ? { abstand: 30 } : undefined));
    doc.push(Docx.pStyled('✓ erledigt / in Ordnung   ◐ teilweise / in Arbeit   ! kritisch – bitte beachten   – neutral',
      { sz: 16, color: '5A6672', before: 40, after: 0 }));

    // Abschnitte im Detail – jeder Punkt als Karte (Rahmen, Kopf mit Nummer und Status).
    // Seitenumbruch-Regel (Michael): Passt ein Abschnitt nicht mehr vollständig auf die
    // angefangene Seite, beginnt er komplett auf einer neuen. Ein Abschnitt, der allein schon
    // länger als eine Seite ist, beginnt ebenfalls oben auf einer neuen Seite (v66) und darf
    // dann zwischen den Karten umbrechen – jede Karte bleibt beisammen. Nur eine Karte, die
    // selbst länger als eine Seite ist (viele Fotos), bricht zwischen ihren Fotozeilen um;
    // ihre Kopfzeile wiederholt sich dann auf der neuen Seite.
    // Word kennt dafür „Absatz mit nächstem zusammenhalten"; die Höhe schätzt Docx.card().
    // Nutzbare Seitenhöhe A4 mit 2-cm-Rändern: 25,7 cm. Die Grenze liegt bewusst etwas
    // darüber: Ist ein zusammengehaltener Block doch zu lang, setzt Word ihn auf eine neue
    // Seite und bricht dann normal um – harmlos. Zu knapp geschätzt würde ein passender
    // Abschnitt zerrissen, genau das soll nicht passieren.
    const SEITE_CM = 26;
    const passt = (cm) => cm <= SEITE_CM;
    for (let i = 0; i < ABS.length; i++) {
      const s = ABS[i];
      const abschnittStart = doc.mark();
      let hoehe = 0.85;
      const punkte = [];                   // [von, bis, hoeheCm] je Karte
      doc.push(Docx.pBar(`${i + 1}. ${s.titel}`, BLAU, `A${i + 1}`));
      for (const [k, p] of s.punkte.entries()) {
        const a = current.antworten[p.id] || {};
        const inhalt = [];
        const text = (t, stil) => inhalt.push({ text: t, stil });
        const fotos = (items, spalten) => { if (items.length) inhalt.push({ fotos: items, spalten }); };
        let status;
        if (p.typ === 'wahl') {
          const at = antwortText(p);
          status = AMPEL[at.ampel] || AMPEL.grau;
          text(at.text, { bold: true, color: status.color, after: 60 });
          const opt = p.optionen.find((x) => x.v === a.status);
          if (opt && opt.text && voll(a.text)) text(labelKurz(opt.text.label) + ': ' + a.text, { after: 60 });
          if (opt && opt.unter) {
            const uo = opt.unter.optionen.find((x) => x.v === (a.unter || {}).status);
            if (uo && uo.text && voll(a.unter.text)) text(labelKurz(uo.text.label) + ': ' + a.unter.text, { after: 60 });
          }
          if (voll(a.notiz)) text('Notiz: ' + a.notiz, { italic: true, color: '5A6672', after: 60 });
          if (opt && opt.fotos) fotos(await fotoItems(p.id));
        } else if (p.typ === 'fortschritt') {
          const st = fortschrittStand(p, a);
          status = AMPEL[st.ampel] || AMPEL.grau;
          text(st.text, { bold: true, color: status.color, after: 60 });
          if (a.status === 'teilweise') {
            let schrank = 0;
            for (const u of sichtbareUnter(p, a)) {
              if (p.schraenke && u.schrank !== schrank) {
                schrank = u.schrank;
                text(`Schrank ${schrank}`, { bold: true, sz: 20, color: BLAU, before: 80, after: 20 });
              }
              const x = bereichVon(a, u.id);
              const z = BEREICH_WORD[x.status] || { zeichen: '?', color: 'B03224', zusatz: ' – offen' };
              text(`${z.zeichen}  ${u.label}${z.zusatz}`, { color: z.color, bold: x.status === 'teilweise', after: 20 });
              if (x.status === 'teilweise' && voll(x.text)) text('Offen / Grund: ' + x.text, { sz: 20, after: 60 });
            }
          }
          if (p.fotos) fotos(await fotoItems(p.id));
        } else if (p.typ === 'zeilen') {
          const st = fortschrittStand(p, a);
          status = AMPEL[st.ampel] || AMPEL.grau;
          text(st.text, { bold: true, color: status.color, after: 60 });
          for (const u of p.zeilen) {
            const x = bereichVon(a, u.id);
            const o = p.optionen.find((q) => q.v === x.status);
            const ok = o && o.ampel === 'gruen';
            text(`${ok ? '✓' : '!'}  ${u.label} – ${o ? o.label : 'offen'}`,
              { color: ok ? '1F7A43' : 'B03224', bold: !ok, after: 20 });
            if (o && o.text && voll(x.text)) text(labelKurz(o.text.label) + ': ' + x.text, { sz: 20, after: 60 });
          }
        } else if (p.typ === 'buehnen') {
          const at = antwortText(p);
          status = AMPEL[at.ampel] || AMPEL.grau;
          text(at.text, { bold: true, color: status.color, after: 60 });
          // v85.11: alle Bühnenfotos in EINE Liste – zwei Hochkant-Fotos stehen dann nebeneinander
          // (Docx.card), und Abschnitt 6 passt auf eine Seite. Die Bühne steht in der Bildunterschrift.
          const alle = [];
          for (const g of p.gruppen.slice(0, +a.status || 0)) {
            for (const it of await fotoItems(p.id + '-' + g.id)) {
              alle.push({ ...it, caption: g.label + (voll(it.caption) ? ' – ' + it.caption.trim() : '') });
            }
          }
          fotos(alle);
        } else if (p.typ === 'frei') {
          status = AMPEL[antwortText(p).ampel] || AMPEL.grau;
          if (a.nichts) text(p.nichts, { color: '5A6672', after: 60 });
          else text(a.text, { after: 60 });
          if (p.fotosFrei || (p.fotosPflicht && !a.nichts)) fotos(await fotoItems(p.id));
        } else if (p.typ === 'fotos') {
          status = fotoAmpel(p);
          if (p.pflichtMin && a.nichts) text(p.nichts, { color: '5A6672', after: 60 });
          else {
            let irgendwas = false;
            for (const g of p.gruppen) {
              const items = await fotoItems(p.id + '-' + g.id);
              if (!items.length) continue;
              irgendwas = true;
              text(g.label, { bold: true, sz: 20, after: 40 });
              fotos(items, p.wordSpalten);   // Fortschrittsbilder: drei nebeneinander (v85.12)
            }
            if (!irgendwas) text('keine Fortschrittsbilder', { color: '5A6672', after: 60 });
          }
        }
        const karte = await doc.card({
          nr: `${i + 1}.${k + 1}`,
          titel: p.typ === 'fotos' ? p.titel.replace(/\s*\(.*\)$/, '') : p.titel,
          anker: `P${i + 1}_${k + 1}`,
          status: status || AMPEL.grau,
          inhalt,
        });
        const von = doc.mark();
        doc.push(karte.xml);
        punkte.push([von, doc.mark(), karte.hoeheCm]);
        hoehe += karte.hoeheCm;
      }
      if (passt(hoehe)) doc.keepTogether(abschnittStart);
      else {
        // Der Abschnitt beginnt oben auf einer Seite (s. u.). Balken und so viele Karten, wie auf
        // diese Seite passen, bleiben zusammen – sonst stünde z. B. „4.1" allein auf der Seite und
        // die große Fotokarte „4.2" rutschte auf die nächste (fast leere Seite, Test v67).
        // Danach jede Karte für sich. Eine überlange Karte bleibt frei (der Balken hängt per
        // keepNext trotzdem an ihr).
        let n = 0;
        for (let summe = 0.85; n < punkte.length && passt(summe + punkte[n][2]); n++) summe += punkte[n][2];
        if (n > 0) doc.keepTogether(abschnittStart, punkte[n - 1][1]);
        for (const [von, bis, cm] of punkte.slice(n)) if (passt(cm)) doc.keepTogether(von, bis);
        // Ein überlanger Abschnitt beginnt trotzdem auf einer neuen Seite (Michael, v66) –
        // bis v65 fing er unten auf der angefangenen Seite an (KW 42 Eichstätt: Punkt 3).
        doc.pageBreakBefore(abschnittStart);
      }
    }
    // Unsichtbare Daten für die Gesamtübersicht im AVL-Tool (ab v83, nur katalog 2).
    if (current.katalog >= 2) doc.daten('urn:nfk-doku:wochenbericht:1', 'nfkWochenbericht', berichtsDaten(h));
    // Kopf-/Fußzeile ab Seite 2: welcher Bericht, welche Seite.
    doc.kopfFuss({ kopf: ['Wochenbericht ' + kwText(current.kw), h.filiale].filter(Boolean).join(' · ') });
    return { blob: await doc.toBlob(), o };
  }

  function dateiname(job) {
    const clean = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '').trim();
    const h = job.header || {};
    const nr = App.filialNr(h.filiale) || (clean(h.filiale).match(/\d+/) || [])[0] || 'Projekt';
    const ort = clean(h.ort).replace(/\s+/g, '_');
    const o = kwParse(current.kw);
    return ['Wochenbericht', 'LI' + nr, ort, `KW${String(o.woche).padStart(2, '0')}_${o.jahr}`]
      .filter(Boolean).join('_').replace(/_+/g, '_') + '.docx';
  }

  async function exportieren() {
    if (!current) return;
    await saveNow();
    await zaehleFotos();
    const offenAnz = pflichtPunkte().filter((p) => !punktFertig(p)).length + (kopfFertig() ? 0 : 1);
    if (offenAnz) {
      await markiereOffene();
      App.toast(`Noch ${offenAnz} Punkt(e) offen – rot markiert. Erst danach gibt es den Word-Bericht.`, 4500);
      return;
    }
    App.toast('Erzeuge Wochenbericht…');
    try {
      const job = App.getCurrentJob();
      const { blob } = await erzeugeWord();
      const name = dateiname(job);
      const geteilt = await App.shareFile(blob, name, Docx.MIME, `Wochenbericht ${kwText(current.kw)} ${(job.header || {}).filiale || ''}`.trim());
      if (geteilt) { current.exportiertAm = Date.now(); await saveNow(); renderArchiv(); }
    } catch (err) {
      console.error(err);
      App.toast('Wochenbericht fehlgeschlagen: ' + (err.message || err));
    }
  }

  // v83.3: Büro, LiLi, Backschema, Headset haben in katalog 2 „noch nicht begonnen / teilweise /
  // fertig“ statt Ja/Nein. Vorhandene Antworten: ja -> fertig, nein -> nicht. Liefert true bei Änderung.
  function jaNeinUmstellen(job) {
    let geaendert = false;
    for (const b of liste(job)) {
      if (b.katalog !== 2 || !b.antworten) continue;
      for (const pid of ['f8', 'f9', 'f10', 'f11']) {
        const a = b.antworten[pid];
        const neu = a && { ja: 'fertig', nein: 'nicht' }[a.status];
        if (neu) { a.status = neu; geaendert = true; }
      }
    }
    return geaendert;
  }

  // v85.9: Berichte mit katalog 2, aus denen noch kein Word-Bericht erstellt wurde, bekommen die
  // neuen Punkte (Spannungsversorgung, Hebebühnen) dazu – sonst fehlten sie im Bericht der laufenden
  // Woche, der schon vor dem Update begonnen war. Bisherige Antworten bleiben, die Punkte sind
  // gleich geblieben (katalog 3 = katalog 2 + neue Punkte). Verschickte Berichte bleiben, wie sie sind.
  function aufKatalog3(job) {
    let geaendert = false;
    for (const b of liste(job)) {
      if (b.katalog !== 2 || b.exportiertAm) continue;
      b.katalog = 3;
      if (!b.antworten) b.antworten = {};
      if (!b.vor) b.vor = {};
      vorbelegen(job, b, true);
      geaendert = true;
    }
    return geaendert;
  }

  // ------------------------------------------------------------- Einstieg
  async function enter() {
    const job = App.getCurrentJob();
    if (!job) return;
    try { await altFotosUmziehen(job); } catch (e) { console.warn('Fotos „Serverschränke" umziehen fehlgeschlagen', e); }
    if (jaNeinUmstellen(job) | aufKatalog3(job)) await App.saveCurrentJob();
    // Rückkehr aus einem anderen Bereich: den zuletzt geöffneten Bericht weiterzeigen.
    // Nach einem Auftragswechsel hat reset() ihn verworfen – dann die aktuelle KW.
    if (current) { await zaehleFotos(); await render(); return; }
    await oeffne(kwKey(isoWoche(new Date())));
  }

  function init() {
    setupInputs();
    const sel = $('#wbKw');
    if (sel) sel.onchange = () => oeffne(sel.value);
    const gp = $('#wbGespraech');
    if (gp) Namen.anbinden(gp);           // Technikerliste + eigene Namen
    if (gp) gp.oninput = () => {
      current.gespraechspartner = gp.value;
      const kopf = $('#wbKopf');
      if (kopf && kopfFertig()) kopf.classList.remove('missing');
      scheduleSave(); aktualisiere();
    };
    const ex = $('#wbExportBtn');
    if (ex) ex.onclick = App.busy(exportieren);
  }

  // Auftrag gewechselt: den geöffneten Bericht vergessen, damit er nicht im neuen landet.
  function reset() { current = null; fotoZahl = new Map(); pruefModus = false; secStand = new Map(); offenSub = new Set(); }

  return { init, enter, flush, reset, ABSCHNITTE, ABSCHNITTE_V1, isoWoche, kwKey };
})();
