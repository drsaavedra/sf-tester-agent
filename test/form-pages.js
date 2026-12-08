'use strict';

// Local pages of Aura lookups that more than one form test file renders, measured on scratch orgs (see each note).
// No org: a Task's Name is an Aura lookup (measured on sfui-s4-flow, 2026-11-12): its choice is a pill in a list
// "Name - Current Selection: …", its listbox has no name, and its record rows are <a role=option> with no record id.
const AURA_REMOVE = 'To remove the selected record, press Backspace or Del.';
const auraLookup = (rows) => `<div role="dialog"><ul><li><span>Name</span><div id="box"></div></li></ul><button>Save</button></div>
  <script>
    window.box = document.getElementById('box'); // a window property: a second setContent redeclares no const
    window.pill = (name) => { box.innerHTML = '<ul role="list" aria-label="Name - Current Selection: ' + name + ' (Contact)"><li><div>' + name + '</div><button onclick="search()">${AURA_REMOVE}</button></li></ul>'; };
    window.search = () => { box.innerHTML = '<input role="combobox" aria-label="Name" oninput="document.body.dataset.typed=this.value"><div role="listbox">'
      + '<div role="option">Search Contacts in Contacts</div><div role="listbox">' + ${JSON.stringify(rows)} + '</div><div role="option">New Contact</div></div>'; };
    pill('Old Contact');
  </script>`;
const auraRow = (name, second, where) => `<a role="option" href="#" onclick="document.body.dataset.picked='${where}';pill('${name}');return false"><div>${name}</div><div>${second}</div></a>`;

// No org: Name's switcher (measured on sfui-s4-flow) is a button "Name—Current Selection: Contacts, Pick an object" whose
// menu lists the objects by plural label; the box then searches the object chosen.
const switcherLookup = (rows) => `<div role="dialog"><ul><li><span>Name</span>
  <button id="sw" aria-label="Name—Current Selection: Contacts, Pick an object" onclick="document.getElementById('menu').hidden=false">Contacts</button>
  <div id="menu" role="menu" hidden><div role="menuitem" onclick="pickObject('Contacts')">Contacts</div><div role="menuitem" onclick="pickObject('Leads')">Leads</div></div>
  <input role="combobox" aria-label="Name" oninput="search()"><div role="listbox"><div role="listbox" id="rows"></div></div></li></ul><button>Save</button></div>
  <script>
    window.rows = ${JSON.stringify(rows)}; window.shown = 'Contacts';
    window.pickObject = (o) => { shown = o; document.body.dataset.switched = (document.body.dataset.switched || '') + o; document.getElementById('menu').hidden = true;
      document.getElementById('sw').setAttribute('aria-label', 'Name—Current Selection: ' + o + ', Pick an object'); };
    window.search = () => { document.getElementById('rows').innerHTML = rows[shown]; };
    window.pill = (n) => { document.getElementById('rows').innerHTML = ''; document.querySelector('li').insertAdjacentHTML('beforeend', '<ul role="list" aria-label="Name - Current Selection: ' + n + '"><li><div>' + n + '</div></li></ul>'); };
  </script>`;

module.exports = { AURA_REMOVE, auraLookup, auraRow, switcherLookup };
