import { LightningElement } from 'lwc';
import maySeeMore from '@salesforce/customPermission/SfUi_See_More';

// A crew list with the states a page check meets: empty, loading, 60 rows, a cut name, an error and less access.
// Its data stays in the component: Export and Send plan only say so in the status line. test/prototype/crew.html draws it.
const FIRST = ['Ada', 'Ben', 'Chloe', 'Dev', 'Elena', 'Femi', 'Grace', 'Hugo', 'Iris', 'Jonas', 'Kira', 'Liam'];
const LAST = ['Park', 'Mori', 'Silva', 'Novak', 'Haddad'];
const ROLES = ['Captain', 'First officer', 'Purser', 'Flight attendant'];
const SAMPLE = LAST.flatMap((last, l) => FIRST.map((first, f) => ({ name: `${first} ${last}`, role: ROLES[(l + f) % ROLES.length] })));
const fold = (text) => text.trim().toLowerCase();
// The sample joins the members that are there, one saved while it loads included, each name once.
const withSample = (members) => [...members, ...SAMPLE.filter((s) => !members.some((m) => fold(m.name) === fold(s.name)))];

export default class SfUiCrew extends LightningElement {
    canChange = maySeeMore;
    members = [];
    find = '';
    adding = false;
    loading = false;
    error;
    said;

    get shown() {
        return this.members.filter((m) => fold(m.name).includes(fold(this.find)));
    }
    get hasMembers() {
        return this.members.length > 0;
    }
    get hasShown() {
        return this.shown.length > 0;
    }
    get count() {
        return `${this.shown.length} crew`;
    }
    get status() {
        return this.hasMembers ? 'Ready to send' : 'Draft';
    }
    get cannotSend() {
        return !this.hasMembers;
    }

    disconnectedCallback() {
        clearTimeout(this.timer);
    }

    // The element may only exist after the render that this change starts.
    focusOn(name) {
        Promise.resolve().then(() => this.template.querySelector(`[data-id="${name}"]`)?.focus());
    }

    handleFind(event) {
        this.find = event.target.value;
    }
    handleExport() {
        this.said = this.hasMembers ? 'Crew exported' : 'Nothing to export';
    }
    handleClear() {
        clearTimeout(this.timer);
        this.loading = false;
        this.members = [];
        this.find = '';
        this.said = 'List cleared';
    }
    handleInactive(event) {
        this.said = event.target.checked ? 'Inactive shown' : 'Inactive hidden';
    }
    handleEmail(event) {
        this.said = event.target.checked ? 'Email on' : 'Email off';
    }
    handleLoad() {
        clearTimeout(this.timer);
        this.loading = true;
        this.said = '';
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this.timer = setTimeout(() => {
            this.loading = false;
            this.members = withSample(this.members);
            this.said = 'Sample crew loaded';
        }, 1500);
    }
    handleSend() {
        this.said = 'Plan sent';
    }

    handleAdd() {
        this.adding = true;
        this.focusOn('name');
    }
    handleCancel() {
        this.adding = false;
        this.error = undefined;
        this.focusOn('add');
    }
    handleName() {
        this.error = undefined;
    }
    handleSave() {
        const [nameBox, roleBox] = ['name', 'role'].map((id) => this.template.querySelector(`[data-id="${id}"]`));
        this.error = undefined;
        if (!nameBox.reportValidity()) {
            nameBox.focus();
            return;
        }
        const name = nameBox.value.trim();
        if (this.members.some((m) => fold(m.name) === fold(name))) {
            this.error = 'That person is already on the crew.';
            nameBox.focus();
            return;
        }
        this.members = [...this.members, { name, role: (roleBox.value || '').trim() }];
        this.adding = false;
        this.said = 'Member added';
        this.focusOn('add');
    }
}
