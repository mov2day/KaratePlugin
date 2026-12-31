module.exports = [
    'Feature: Load export',
    'Scenario: correlated shipment',
    "Given path 'shipments'",
    'And request {"count":2,"code":"007","express":true,"note":null}',
    'When method post',
    'Then status 201',
    '* def shipmentId = response.id',
    "Given path 'shipments', shipmentId",
    'When method get',
    'Then status 200',
    'Scenario: unsupported',
    "* def custom = Java.type('example.Custom')",
].join('\n');
