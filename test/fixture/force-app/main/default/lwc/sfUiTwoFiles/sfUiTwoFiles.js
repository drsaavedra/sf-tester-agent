import { LightningElement } from 'lwc';

// Two labelled file inputs in one component: an upload must name the one it means.
export default class SfUiTwoFiles extends LightningElement {
    contract;
    invoice;

    handleFile(event) {
        this[event.target.name] = event.detail.files[0].name;
    }
}
