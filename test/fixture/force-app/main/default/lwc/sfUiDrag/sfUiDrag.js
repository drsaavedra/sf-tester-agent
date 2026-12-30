import { LightningElement, track } from 'lwc';

// Items dragged with HTML5 events. Done keeps a drop, Locked only highlights and never accepts one, Ignored accepts it
// and does nothing. The status says which item the DataTransfer carried.
const BOX = 'slds-box slds-m-top_small';
export default class SfUiDrag extends LightningElement {
    open = ['Alpha', 'Beta', 'Gamma'];
    log = 'Nothing dropped';
    @track zones = ['Done', 'Locked', 'Ignored'].map((name) => ({ name, items: [], cls: BOX }));

    zoneOf(event) {
        return this.zones.find((z) => z.name === event.currentTarget.dataset.zone);
    }
    start(event) {
        event.dataTransfer.setData('text/plain', event.currentTarget.dataset.name);
    }
    enter(event) {
        this.zoneOf(event).cls = `${BOX} slds-theme_info`;
    }
    leave(event) {
        this.zoneOf(event).cls = BOX;
    }
    over(event) {
        if (event.currentTarget.dataset.zone !== 'Locked') event.preventDefault();
    }
    drop(event) {
        event.preventDefault();
        const zone = this.zoneOf(event);
        zone.cls = BOX;
        if (zone.name !== 'Done') return;
        const name = event.dataTransfer.getData('text/plain');
        this.open = this.open.filter((x) => x !== name);
        zone.items = [...zone.items, name];
        this.log = `Dropped ${name} on ${zone.name}`;
    }
}
