({
    create: function (cmp) {
        cmp.find('nav').navigate({
            type: 'standard__objectPage',
            attributes: { objectApiName: 'SfUiHome__c', actionName: 'new' }
        });
    }
});
